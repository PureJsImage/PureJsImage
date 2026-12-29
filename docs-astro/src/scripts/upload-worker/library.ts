// The only boundary between the upload tool and the image library.
import {
  type ConvertResult,
  convert,
  convertMany,
  explainConvert,
} from '../../../../src/convert/index.ts'
import { inspect } from '../../../../src/inspect/index.ts'
import { defaultImageLimits } from '../../../../src/limits.ts'
import { BlobSource } from '../../../../src/source.ts'
import { available, defaults, job, type Settings } from './settings.ts'

export interface RequestData {
  file: File
  settings: Settings
  first: boolean
}
interface Part {
  label: string
  bytes: number
}
interface Output {
  name: string
  width: number
  height: number
  blob: Blob
  changes: string[]
}
// Only the facts available before convert can supply a source description.
// File names stay in the document, never in the report.
interface Description {
  format: string
  bytes: number
  declared?: { mimeType: string }
  stored?: { width: number; height: number }
  width?: number
  height?: number
  orientation?: number
  bitDepth?: number
  hasAlpha?: boolean
  frames: number
  pages?: number
}
export interface Report {
  source: Description
  facts: string[]
  parts: Part[]
  outputs: Output[]
  comparison?: Blob
  still?: Blob
  mode: 'browser' | 'handler' | 'extra' | 'file' | 'memory' | 'signature' | 'detail' | 'gps'
  divider?: boolean
  transparent?: boolean
  signature?: number[]
  alternate?: Blob
  jpegBytes?: number
  precise?: Blob
  embedded: { label: string; blob: Blob }[]
  tall: boolean
  format: Settings['format']
  losses: string[]
  cameraTagsRemoved?: boolean
  keepsAnimation?: boolean
  tags?: string[]
  label: string
  message: string
  refused?: string
  path: string
  required?: number
}
export type Reply = { stage: string } | { error: string } | { consent: true } | { report: Report }

function blob(bytes: Uint8Array, type: string) {
  return new Blob([Uint8Array.from(bytes)], { type })
}

// Remove only a complete JPEG header segment. Stop before compressed pixels.
function without(bytes: Uint8Array, marker: number, prefix: string) {
  const parts: Blob[] = []
  let start = 0
  for (let i = 2; i + 4 < bytes.length && bytes[i] === 255; ) {
    const id = bytes[i + 1]
    if (id === 218 || id === 217) break
    const size = (bytes[i + 2] ?? 0) * 256 + (bytes[i + 3] ?? 0)
    if (size < 2 || i + size + 2 > bytes.length) break
    if (
      id === marker &&
      new TextDecoder().decode(bytes.subarray(i + 4, i + 4 + prefix.length)) === prefix
    ) {
      parts.push(blob(bytes.subarray(start, i), 'image/jpeg'))
      start = i + size + 2
    }
    i += size + 2
  }
  return new Blob([...parts, blob(bytes.subarray(start), 'image/jpeg')], { type: 'image/jpeg' })
}
async function preview(input: Blob, frame?: number) {
  const result = await convert(
    input,
    { format: 'png', width: 480, height: 600, ...(frame === undefined ? {} : { frame }) },
    { limits: jobLimits },
  )
  return blob(result.bytes, 'image/png')
}
const jobLimits = job(defaults).options.limits

// A GPS directory can contain a clock alone. Require a pair of coordinates.
function locationTags(exif: Uint8Array) {
  const view = new DataView(exif.buffer, exif.byteOffset, exif.length)
  if (exif.length < 8) return
  const little = view.getUint16(0) === 0x4949
  const short = (i: number) => view.getUint16(i, little)
  const long = (i: number) => view.getUint32(i, little)
  if (short(2) !== 42) return
  function find(offset: number, id: number) {
    if (offset + 2 > exif.length) return
    const end = offset + 2 + 12 * short(offset)
    if (end > exif.length) return
    for (let i = offset + 2; i < end; i += 12) if (short(i) === id) return i
  }
  const root = long(4)
  const gps = find(root, 0x8825)
  if (!gps) return
  function degrees(offset: number, id: number, positive: string, negative: string, max: number) {
    const ref = find(offset, id - 1)
    const p = find(offset, id)
    if (!ref || !p || short(p + 2) !== 5 || long(p + 4) !== 3) return
    const start = long(p + 8)
    if (start + 24 > exif.length) return
    const axis = String.fromCharCode(view.getUint8(ref + 8))
    if (axis !== positive && axis !== negative) return
    const part = (i: number) => long(start + i) / long(start + i + 4)
    const v = part(0) + part(8) / 60 + part(16) / 3600
    if (v <= max && part(8) < 60 && part(16) < 60) return `${v.toFixed(5)}° ${axis}`
  }
  const lat = degrees(long(gps + 8), 2, 'N', 'S', 90)
  const lon = degrees(long(gps + 8), 4, 'E', 'W', 180)
  if (!lat || !lon) return
  const tags = ['Position']
  const sub = find(root, 34665)
  if (find(root, 306) || (sub && find(long(sub + 8), 36867))) tags.push('Date')
  if (find(root, 271) || find(root, 272)) tags.push('Camera')
  return { tags, point: `${lat}, ${lon}` }
}

// Only the explicit reveal action returns a value, separate from the report.
export async function position(file: File) {
  const { jpegCodec } = await import('../../../../src/codec-entries/jpeg.ts')
  const held = await jpegCodec.preservedMetadata?.(new BlobSource(file), defaultImageLimits)
  return held?.exif && locationTags(held.exif)?.point
}

function jpegParts(bytes: Uint8Array): Part[] {
  const sizes = new Map<string, number>()
  let rest = bytes.length
  for (let i = 2; i + 4 <= bytes.length && bytes[i] === 255; ) {
    const end = i + 2 + (bytes[i + 2] ?? 0) * 256 + (bytes[i + 3] ?? 0)
    if (end > bytes.length || end < i + 4 || bytes[i + 1] === 218) break
    const prefix = new TextDecoder().decode(bytes.subarray(i + 4, Math.min(end, i + 38)))
    const label = prefix.startsWith('Exif')
      ? 'EXIF'
      : prefix.startsWith('ICC_PROFILE')
        ? 'Color profile'
        : prefix.startsWith('http://ns.adobe.com/xap/')
          ? 'XMP'
          : prefix.startsWith('Adobe')
            ? 'Adobe marker'
            : ''
    if (label) {
      sizes.set(label, (sizes.get(label) ?? 0) + end - i)
      rest -= end - i
    }
    i = end
  }
  return sizes.size
    ? [
        ...Array.from(sizes, ([label, bytes]) => ({ label, bytes })),
        { label: 'Picture and other data', bytes: rest },
      ]
    : []
}

async function browserView(input: Blob, width: number, height: number) {
  const bitmap = await createImageBitmap(input, {
    resizeWidth: width,
    resizeHeight: height,
    resizeQuality: 'high',
  })
  try {
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error('Cannot draw this picture')
    ctx.drawImage(bitmap, 0, 0, width, height)
    return await canvas.convertToBlob()
  } finally {
    bitmap.close()
  }
}

async function jpegDetails(file: File, result: Report) {
  const { jpegCodec } = await import('../../../../src/codec-entries/jpeg.ts')
  const source = new BlobSource(file)
  const meta = await jpegCodec.metadata(source, defaultImageLimits)
  const held = await jpegCodec.preservedMetadata?.(source, defaultImageLimits)
  const gps = held?.exif && locationTags(held.exif)
  if (held?.exif) result.facts.push(gps ? 'EXIF with position tags' : 'EXIF')
  if (held?.icc) result.facts.push('ICC color profile')
  if (meta.colorSpace) result.facts.push(meta.colorSpace.toUpperCase())
  const bytes = new Uint8Array(await file.arrayBuffer())
  result.parts = jpegParts(bytes)
  const last = result.outputs.at(-1)
  if (!last) return
  if (gps) {
    result.mode = 'gps'
    result.tags = gps.tags
    result.label = 'Rename only'
    result.comparison = await browserView(file, last.width, last.height)
    result.message = 'Renaming the original leaves the position in the file.'
    return
  }
  if (meta.colorSpace === 'ycck' || meta.colorSpace === 'cmyk') {
    const stripped = without(bytes, 238, 'Adobe')
    if (stripped.size !== file.size) {
      result.label = 'Adobe marker removed'
      result.comparison = await browserView(stripped, last.width, last.height)
      result.divider = true
      result.message =
        'Without the Adobe marker the browser has to guess how to read the four ink channels.'
      return
    }
  }
  if (meta.orientation && meta.orientation !== 1) {
    result.comparison = await browserView(
      without(bytes, 225, 'Exif'),
      meta.orientation >= 5 ? last.height : last.width,
      meta.orientation >= 5 ? last.width : last.height,
    )
    result.message =
      'The simple handler removes the orientation tag before turning the picture. The web copy turns it upright first.'
    result.label = 'Orientation tag removed'
    return
  }
  if (meta.auxiliaryImages) {
    const { inspectGainMapImage } = await import('../../../../src/hdr/index.ts')
    const hdr = await inspectGainMapImage(bytes)
    if (hdr.status === 'valid' && hdr.container === 'jpeg') {
      const { start, end } = hdr.gainMapRange
      result.mode = 'extra'
      result.label = 'HDR gain map'
      result.facts.push(
        `HDR gain map ${hdr.gainMapDimensions.width} × ${hdr.gainMapDimensions.height}`,
      )
      result.message =
        'Saving only the main photo loses the map that tells an HDR screen how much to brighten each area. These web copies leave it out too.'
      result.comparison = await preview(file.slice(start, end))
      result.parts = [
        { label: 'Photo and headers', bytes: start },
        { label: 'Gain map', bytes: end - start },
      ]
      if (end < file.size) result.parts.push({ label: 'Other bytes', bytes: file.size - end })
      return
    }
    result.facts.push(`${meta.auxiliaryImages} extra pictures`)
  }
  const { readXmp } = await import('../../../../src/photo-metadata.ts')
  const offset = new TextDecoder()
    .decode(bytes.subarray(0, 65536))
    .match(/GCamera:MicroVideoOffset="(\d+)"/)?.[1]
  const start = file.size - Number(offset)
  if (
    start > 0 &&
    start + 12 < file.size &&
    bytes[start - 2] === 255 &&
    bytes[start - 1] === 217 &&
    new TextDecoder().decode(bytes.subarray(start + 4, start + 8)) === 'ftyp'
  ) {
    const packet = await readXmp(bytes.subarray(0, start)).catch(() => undefined)
    if (
      packet?.includes('GCamera:MotionPhoto="1"') &&
      packet.includes(`GCamera:MicroVideoOffset="${offset}"`)
    ) {
      result.mode = 'extra'
      result.label = 'Film'
      result.message =
        'Reading just the JPEG leaves out the film at the end. Play it here. The web copies are stills.'
      result.parts = [
        { label: 'Still', bytes: start },
        { label: 'Film', bytes: file.size - start },
      ]
      result.comparison = file.slice(start, file.size, 'video/mp4')
      result.facts.push('Motion photo', 'XMP')
      return
    }
  }
  const xmp = await readXmp(bytes).catch(() => undefined)
  if (xmp) result.facts.push('XMP')
  const mask = xmp?.match(/GDepth:Data="([A-Za-z0-9+/=]+)"/)?.[1]
  if (mask && mask.length < 4000000 && xmp?.includes('http://ns.google.com/photos/1.0/depthmap/')) {
    result.comparison = await preview(
      blob(
        Uint8Array.from(atob(mask), (c) => c.charCodeAt(0)),
        'application/octet-stream',
      ),
    )
    result.mode = 'extra'
    result.label = 'Depth picture'
    result.facts.push('Depth picture')
    result.message =
      'A flat copy loses the distance information used to blur the background. The web copies also leave it out.'
    return
  }
  if (held?.icc) {
    result.comparison = await browserView(
      without(bytes, 226, 'ICC_PROFILE'),
      last.width,
      last.height,
    )
    result.divider = true
    result.label = 'Color profile ignored'
    result.message =
      'A simple upload handler can treat the stored colors as sRGB. The web copy reads the profile before converting to sRGB.'
  }
}

// PNG image data before the first frame control is a separate poster.
async function poster(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const view = new DataView(bytes.buffer)
  let data = false
  const parts = [file.slice(0, 8)]
  for (let pos = 8; pos + 12 <= file.size; ) {
    const end = pos + 12 + view.getUint32(pos)
    if (end > file.size) return
    const kind = new TextDecoder().decode(bytes.subarray(pos + 4, pos + 8))
    if (kind === 'fcTL' && !data) return
    if (kind === 'IDAT') data = true
    if (kind === 'IDAT' || kind === 'IHDR' || kind === 'PLTE' || kind === 'tRNS' || kind === 'IEND')
      parts.push(file.slice(pos, end))
    pos = end
    if (kind === 'IEND') return preview(new Blob(parts, { type: 'image/png' }))
  }
}

async function detail(input: Blob) {
  const bitmap = await createImageBitmap(input)
  const canvas = new OffscreenCanvas(720, 480)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('Cannot draw a detail')
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(bitmap, 116, 43, 90, 60, 0, 0, 720, 480)
  bitmap.close()
  return canvas.convertToBlob()
}

export async function processFile(
  { file, settings, first }: RequestData,
  stage: (message: string) => void,
): Promise<Reply> {
  const { options } = job(settings)
  const details = await inspect(file, { limits: options.limits })
  const heic = details.format?.includes('HEIF') || details.format?.includes('HEIC')
  if (heic && !settings.heic) return { consent: true }
  const codec = heic
    ? (await import('../../../../src/codec-entries/experimental/heic.ts')).experimentalHeicCodec
    : undefined
  const args = codec ? { ...options, codecs: [codec] } : options
  const format = codec ? 'HEIC' : (details.format ?? 'Unknown')
  const data = details.image
  const extra =
    codec ??
    (format === 'TIFF'
      ? (await import('../../../../src/codec-entries/tiff.ts')).tiffCodec
      : format === 'PNG'
        ? (await import('../../../../src/codec-entries/png.ts')).pngCodec
        : undefined)
  const meta = await extra?.metadata(new BlobSource(file), defaultImageLimits)
  const pages = format === 'TIFF' ? (meta?.frames ?? 1) : 1
  const width = meta?.width ?? data?.width ?? details.datasets[0]?.width
  const height = meta?.height ?? data?.height ?? details.datasets[0]?.height
  const orientation = meta?.orientation ?? data?.orientation
  const bits = meta?.bitDepth ?? data?.bitDepth
  const facts: string[] = []
  if (width && height && width * height > options.limits.maxPixels)
    throw Error('This picture exceeds the 32 million pixel limit.')
  if (meta?.resolutionLevels && meta.resolutionLevels > 1)
    facts.push(`${meta.resolutionLevels} sizes`)
  if (details.layers) facts.push(`${details.layers.count} layers`)
  const frames = meta?.frames ?? details.datasets[0]?.frames ?? 1
  if (frames > 100 || (width && height && frames > 1 && width * height * frames > 64000000))
    throw Error('Too many pixels across the frames for this preview.')
  // A JPEG copy of a large JPEG has a known memory bound today.
  const large = width && height && width * height > 8000000 && format === 'JPEG'
  if (first && large) settings = { ...settings, format: 'jpeg' }
  const rotated = orientation && orientation >= 5
  const tall = !!(width && height && (rotated ? width > 2 * height : height > 2 * width))
  settings = { ...settings, tall }
  const { recipes } = job(pages > 1 ? { ...settings, frame: settings.frame ?? 1 } : settings)
  const swap = orientation && orientation >= 5
  const result: Report = {
    source: {
      format,
      bytes: file.size,
      ...(file.type ? { declared: { mimeType: file.type } } : {}),
      ...(width && height
        ? {
            stored: { width, height },
            width: swap ? height : width,
            height: swap ? width : height,
          }
        : {}),
      ...(orientation ? { orientation } : {}),
      ...(bits ? { bitDepth: bits } : {}),
      ...(data?.hasAlpha !== undefined ? { hasAlpha: data.hasAlpha } : {}),
      ...(pages > 1 ? { pages } : {}),
      frames: pages > 1 ? 1 : frames,
    },
    facts,
    outputs: [],
    parts: [],
    path: '',
    label: '',
    message: '',
    mode: 'handler',
    embedded: [],
    losses: [],
    format: settings.format,
    tall,
  }
  if (large) {
    result.mode = 'memory'
    result.label = 'All pixels in memory'
    result.message =
      'A canvas uses four bytes per pixel. Each square shows how much memory that step takes.'
  } else if (details.layers) {
    result.message = 'A flat preview loses the separate layers. Keep the original for editing.'
    result.losses.push('Editable layers')
  } else if (bits && bits > 8) {
    result.message = 'An eight-bit canvas rounds the original shades.'
  }
  stage('Checking memory')
  const plan = await explainConvert(file, recipes.large, {
    ...args,
    maxManagedBytes: options.maxManagedBytes ?? 512 * 1024 ** 2,
  })
  const memory = plan.managedMemory
  const read = plan.reads.scaleDenominator
  result.path = [
    settings.limit ? 'Each size runs separately.' : 'One call makes all three sizes.',
    plan.memory.wholePicture ? 'A step holds the whole picture.' : '',
    read > 1 ? `The decoder reads at 1/${read} scale.` : '',
    `The largest copy needs ${plan.memory.outputPixelBytes.toLocaleString('en-US')} bytes for its output pixels.`,
  ]
    .filter(Boolean)
    .join(' ')
  if (memory?.requiredBytes !== undefined) result.required = memory.requiredBytes
  if (settings.limit && memory?.status !== 'fits') {
    result.refused =
      memory?.status === 'over'
        ? 'The largest copy exceeds this limit.'
        : 'There is no known bound for this conversion. No copies were made.'
    return { report: result }
  }
  stage('Making three sizes')
  const files: Record<string, ConvertResult> = {}
  try {
    if (settings.limit && !available.explainConvertMany) {
      for (const [key, recipe] of Object.entries(recipes))
        files[key] = await convert(file, recipe, args)
    } else Object.assign(files, await convertMany(file, recipes, args))
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'TRUNCATED_INPUT' &&
      format === 'JPEG'
    ) {
      result.refused = 'The JPEG ends early. Choose a complete file.'
      result.label = 'Half a file accepted'
      result.message =
        'A simple upload handler can show a gray area where pixels are missing. Strict decoding stops before saving a broken copy.'
      const partial = await convert(
        file,
        { format: 'png', width: 480, height: 600, tolerantDecoding: 'partial' },
        args,
      ).catch(() => undefined)
      if (partial) result.comparison = blob(partial.bytes, 'image/png')
      return { report: result }
    }
    throw error
  }
  for (const [name, f] of Object.entries(files)) {
    result.outputs.push({
      name,
      width: f.width,
      height: f.height,
      blob: blob(f.bytes, f.mimeType),
      changes: f.changes.map((c) => c.message),
    })
  }
  stage('Comparing the pictures')
  const largest = result.outputs.at(-1)
  // Only the adapter interprets conversion changes. The page renders facts.
  const changes = files.large?.changes ?? []
  for (const change of changes) {
    if (change.code === 'METADATA_DROPPED') {
      if (change.message.includes('EXIF')) {
        result.cameraTagsRemoved = true
        result.losses.push('Camera tags')
      }
      if (change.message.includes('ICC')) result.losses.push('Original color profile')
      if (change.message.includes('XMP')) result.losses.push('XMP tags')
    }
    if (change.code === 'PRECISION_REDUCED') result.losses.push('Extra precision')
    if (change.code === 'ALPHA_FLATTENED') result.losses.push('Transparency')
    if (change.code === 'FRAMES_DROPPED')
      result.losses.push(pages > 1 ? 'Other pages' : 'Other frames')
  }
  if (largest && frames > 1 && pages === 1 && !changes.some((c) => c.code === 'FRAMES_DROPPED')) {
    result.keepsAnimation = true
    const still = await browserView(largest.blob, largest.width, largest.height).catch(() =>
      preview(largest.blob, 0),
    )
    if (still) result.still = still
  }
  if (!largest) throw Error('Missing conversion')
  try {
    if (codec && (meta?.resolutionLevels ?? 0) > 1) {
      const { createImageLibrary } = await import('../../../../src/browser.ts')
      const { pngCodec } = await import('../../../../src/codec-entries/png.ts')
      const image = await createImageLibrary([codec, pngCodec]).open(file, {
        resolutionLevel: 1,
        limits: jobLimits,
      })
      result.embedded.push({
        label: 'Thumbnail',
        blob: await image.resize({ width: 160, height: 160, fit: 'inside' }).png().toBlob(),
      })
    }
    if (details.layers) {
      for (const layer of details.layers.items.slice(0, 6)) {
        if (layer.dataset === undefined) continue
        const out = await convert(
          file,
          { format: 'png', dataset: layer.dataset, width: 180, height: 140 },
          { limits: jobLimits },
        )
        result.embedded.push({
          label: `Layer ${layer.index + 1}`,
          blob: blob(out.bytes, out.mimeType),
        })
      }
    }
    if (details.dng?.pictures.some((p) => p.role === 'preview' && p.compression === 7)) {
      const { header, one } = await import('../../../../src/scientific/formats/dng/header.ts')
      const d = await header(new BlobSource(file), {})
      for (const pic of d.info.pictures
        .filter((p) => p.role === 'preview' && p.compression === 7)
        .slice(0, 4)) {
        const dir = d.t.getDirectory(pic.index)
        if (
          !dir ||
          dir.tiled ||
          dir.getTagInfo?.(273)?.count !== 1 ||
          dir.getTagInfo?.(279)?.count !== 1
        )
          continue
        const start = await one(dir, 273, 0),
          size = await one(dir, 279, 0)
        if (start >= 8 && size > 0 && start + size <= file.size)
          result.embedded.push({
            label: 'JPEG preview',
            blob: await preview(file.slice(start, start + size)),
          })
      }
      result.message = 'The camera file contains sensor samples and a JPEG preview.'
    }
    if (format === 'JPEG')
      await jpegDetails(file, result).catch(() => facts.push('Extra pictures not fully checked'))
    if (pages > 1) {
      for (let i = 0; i < Math.min(6, pages); i++)
        result.embedded.push({
          label: `Page ${i + 1}`,
          blob: i === (settings.frame ?? 1) ? largest.blob : await preview(file, i),
        })
      result.message = 'A single copy saves one page. Choose a page below.'
    } else if (format === 'PNG' && frames > 1) {
      const cover = await poster(file)
      if (cover) {
        result.label = 'Poster only'
        result.comparison = cover
        facts.push('Separate poster')
        result.message = `Reading the poster misses all ${frames} frames. ${result.keepsAnimation ? 'The web copy keeps the animation.' : 'This copy saves one frame.'}`
      }
    } else if (format === 'PNG' && bits === 16 && width && height && width * height <= 2000000) {
      const png = await convert(
        file,
        { format: 'png', width: largest.width, height: largest.height },
        { limits: jobLimits },
      )
      if (png.bytes[24] === 16) {
        result.precise = blob(png.bytes, 'image/png')
        result.comparison = largest.blob
        result.alternate = result.precise
        result.label = 'Reduced to 8 bits'
        result.divider = true
        result.message =
          'The web copy rounds the shades to 8 bits. A 16-bit PNG keeps finer steps for editing. Your screen may show both alike.'
      }
    } else if (
      format === 'PNG' &&
      !data?.hasAlpha &&
      width &&
      height &&
      width >= 1200 &&
      height >= 600 &&
      width * height <= 5000000 &&
      settings.format !== 'jpeg' &&
      largest.width >= 206 &&
      largest.height >= 103
    ) {
      const reference = await convert(
        file,
        { format: 'png', width: largest.width },
        { limits: jobLimits },
      )
      const other = await convert(
        reference.bytes,
        { format: 'jpeg', maxBytes: largest.blob.size },
        { limits: jobLimits },
      )
      if (other.width === largest.width && other.height === largest.height) {
        result.mode = 'detail'
        result.jpegBytes = other.bytes.length
        result.comparison = await detail(blob(other.bytes, other.mimeType))
        result.alternate = await detail(largest.blob)
        result.label = 'JPEG at the same byte limit'
        result.message =
          'Both copies have the same byte limit. Compare the same 90 × 60 pixels at 8×.'
      }
    } else if (data?.hasAlpha && settings.format !== 'jpeg') {
      const bitmap = await createImageBitmap(largest.blob)
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0)
        const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data
        if (pixels.some((v, i) => i % 4 === 3 && v < 255)) {
          ctx.globalCompositeOperation = 'destination-over'
          ctx.fillStyle = 'black'
          ctx.fillRect(0, 0, bitmap.width, bitmap.height)
          result.comparison = await canvas.convertToBlob()
          result.transparent = true
          result.divider = true
          result.label = 'Black background'
          result.message =
            'A simple upload handler fills clear pixels with black. The web copy keeps them transparent.'
        }
      }
      bitmap.close()
    }
    if (format === 'WebP' && (file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name))) {
      result.mode = 'signature'
      result.label = 'Trust the .jpg label'
      result.signature = Array.from(new Uint8Array(await file.slice(0, 12).arrayBuffer()))
      result.message = 'A JPEG filter would accept this label. The bytes identify a WebP image.'
    }
  } catch {
    result.facts.push('Some previews could not be read')
  }
  if (result.mode === 'extra' && result.comparison) {
    result.embedded.push({ label: result.label, blob: result.comparison })
    result.losses.push(result.label)
  }
  if (result.mode === 'memory' && result.required === undefined)
    result.message =
      'A canvas uses four bytes per pixel. There is no known upper bound for this conversion.'
  if (format === 'BMP') {
    result.mode = 'file'
    result.label = 'Keep the original'
    result.message = 'Compare the space taken by the original and the largest web copy.'
  }
  if (!result.comparison && result.mode === 'handler') {
    result.mode = 'browser'
    result.label = ''
    const native = await browserView(file, largest.width, largest.height).catch(() => undefined)
    if (native) result.comparison = native
  }
  return { report: result }
}
