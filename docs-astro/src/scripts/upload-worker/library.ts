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
  simple?: string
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

// A GPS directory can contain a clock alone. Require both sets of three
// fractions before reporting a position. Never return the coordinates.
function hasCoordinates(exif: Uint8Array) {
  const view = new DataView(exif.buffer, exif.byteOffset, exif.length)
  if (exif.length < 8) return false
  const little = view.getUint16(0) === 0x4949
  const short = (i: number) => view.getUint16(i, little)
  const long = (i: number) => view.getUint32(i, little)
  if (short(2) !== 42) return false
  function find(offset: number, id: number) {
    if (offset + 2 > exif.length) return
    const end = offset + 2 + 12 * short(offset)
    if (end > exif.length) return
    for (let i = offset + 2; i < end; i += 12) if (short(i) === id) return i
  }
  const gps = find(long(4), 0x8825)
  if (!gps) return false
  return [2, 4].every((id) => {
    const p = find(long(gps + 8), id)
    if (!p || short(p + 2) !== 5 || long(p + 4) !== 3) return false
    const start = long(p + 8)
    return start + 24 <= exif.length && [4, 12, 20].every((i) => long(start + i) > 0)
  })
}

function jpegParts(bytes: Uint8Array): Part[] {
  for (let i = 2; i + 4 <= bytes.length && bytes[i] === 255; ) {
    const end = i + 2 + (bytes[i + 2] ?? 0) * 256 + (bytes[i + 3] ?? 0)
    if (end > bytes.length || end < i + 4) break
    if (bytes[i + 1] === 218)
      return [
        { label: 'Headers', bytes: end },
        { label: 'Scan and remaining data', bytes: bytes.length - end },
      ]
    i = end
  }
  return []
}

async function jpegDetails(file: File, result: Report) {
  const { jpegCodec } = await import('../../../../src/codec-entries/jpeg.ts')
  const source = new BlobSource(file)
  const meta = await jpegCodec.metadata(source, defaultImageLimits)
  const held = await jpegCodec.preservedMetadata?.(source, defaultImageLimits)
  const gps = held?.exif && hasCoordinates(held.exif)
  if (held?.exif) result.facts.push(gps ? 'EXIF with position tags' : 'EXIF')
  if (held?.icc) result.facts.push('ICC color profile')
  if (meta.colorSpace === 'ycbcr')
    result.facts.push('Color stored as brightness and color differences')
  else if (meta.colorSpace) result.facts.push(meta.colorSpace.toUpperCase())
  const bytes = new Uint8Array(await file.arrayBuffer())
  result.parts = jpegParts(bytes)
  if (meta.colorSpace === 'ycck' || meta.colorSpace === 'cmyk') {
    result.message =
      'Rejecting four-channel JPEG files would turn away this print image. The web copy uses RGB colors.'
    result.simple = 'Rejected by a three-channel filter'
    result.label = 'Count color channels'
  }
  if (gps) {
    result.label = 'Rename only'
    result.simple = 'The position is still in the file.'
    result.message =
      'Changing the file name keeps the coordinates. The web copies leave out the camera tags, including the position.'
    return
  }
  if (meta.orientation && meta.orientation !== 1) {
    result.comparison = await preview(without(bytes, 225, 'Exif'))
    result.message =
      'The simple handler removes the orientation tag before turning the picture. The web copy turns it upright first.'
    result.label = 'Ignore orientation'
    return
  }
  if (meta.auxiliaryImages) {
    const { inspectGainMapImage } = await import('../../../../src/hdr/index.ts')
    const hdr = await inspectGainMapImage(bytes)
    if (hdr.status === 'valid' && hdr.container === 'jpeg') {
      const { start, end } = hdr.gainMapRange
      result.label = 'Gain map left out'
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
      result.label = 'Film left out'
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
    result.label = 'Depth picture left out'
    result.facts.push('Depth picture')
    result.message =
      'A flat copy loses the distance information used to blur the background. The web copies also leave it out.'
    return
  }
  if (held?.icc) {
    result.comparison = await preview(without(bytes, 226, 'ICC_PROFILE'))
    result.label = 'Ignore color profile'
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

export async function processFile(
  { file, settings }: RequestData,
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
  // Start on the second page so both pages are visible in the comparison.
  const { recipes } = job(pages > 1 ? { ...settings, frame: settings.frame ?? 1 } : settings)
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
    message:
      'No special handling stood out for this picture. You can check the changes for each size below.',
  }
  if (width && height && width * height > 8000000) {
    result.simple = `${(width * height * 4).toLocaleString('en-US')} bytes for one full copy of the pixels`
    result.label = 'Full size canvas'
    result.message =
      'A small file can fill a large canvas. Reading every pixel as red, green, blue and opacity takes four bytes per pixel.'
  } else if (details.layers) {
    result.message = 'A flat preview loses the separate layers. Keep the original for editing.'
    result.simple = `${details.layers.count} layers become one picture`
  } else if (bits && bits > 8) {
    result.message =
      'An eight-bit canvas rounds the original shades. Close colors can become identical.'
    result.simple = 'Only 256 levels per channel'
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
      result.label = 'Partial decode'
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
  if (largest && frames > 1 && pages === 1 && settings.format !== 'jpeg') {
    const still = await preview(largest.blob, 0).catch(() => undefined)
    if (still) result.still = still
  }
  if (codec && largest && orientation === 6) {
    const image = await createImageBitmap(largest.blob)
    const canvas = new OffscreenCanvas(image.height, image.width)
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.translate(0, image.width)
      ctx.rotate(-Math.PI / 2)
      ctx.drawImage(image, 0, 0)
      result.comparison = await canvas.convertToBlob()
      result.label = 'Ignore rotation'
      result.message =
        'Reading the stored pixels alone misses the clockwise turn recorded in this HEIC file.'
    }
    image.close()
  }
  if (format === 'JPEG')
    await jpegDetails(file, result).catch(() => facts.push('Extra pictures not fully checked'))
  if (pages > 1) {
    result.label = 'First page only'
    result.comparison = await preview(file, 0)
    result.message =
      'A simple upload handler misses everything after page one. Choose a page below to make copies of it.'
  } else if (format === 'PNG' && frames > 1) {
    const cover = await poster(file)
    if (cover) {
      result.label = 'Poster only'
      result.comparison = cover
      facts.push('Separate poster')
      result.message = `Reading the poster misses all ${frames} frames. ${settings.format === 'jpeg' ? 'JPEG saves one frame.' : 'The web copy keeps the animation.'}`
    }
  } else if (data?.hasAlpha && settings.format !== 'jpeg') {
    const bitmap = await createImageBitmap(await preview(file, 0))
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
        result.label = 'Black background'
        result.message =
          'A simple upload handler fills clear pixels with black. The web copy keeps them transparent.'
      }
    }
    bitmap.close()
  }
  if (format === 'WebP' && (file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name))) {
    result.simple = 'Expected JPEG, received WebP'
    result.message = 'A JPEG filter would accept this label. The bytes identify a WebP image.'
  }
  return { report: result }
}
