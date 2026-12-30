// The only boundary between the upload tool and the image library.
import {
  type ConversionCheck,
  type ConvertResult,
  convert,
  convertMany,
  explainConvertMany,
  type SourceDescription,
} from '../../../../src/convert/index.ts'
import { ImageError } from '../../../../src/errors.ts'
import { recognizeInputFormat, requiresOptIn } from '../../../../src/input-format.ts'
import { defaultImageLimits } from '../../../../src/limits.ts'
import { BlobSource, MemorySource } from '../../../../src/source.ts'
import { defaults, job, type Settings } from './settings.ts'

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
  checks: readonly ConversionCheck[]
}
// Prefetch code only. Neither a hint nor a file name selects the decoder.
export async function warm(format: string) {
  switch (format) {
    case 'jpeg':
      return import('../../../../src/codec-entries/jpeg.ts')
    case 'png':
      return import('../../../../src/codec-entries/png.ts')
    case 'tiff':
      return import('../../../../src/codec-entries/tiff.ts')
    case 'psd':
      return import('../../../../src/codec-entries/psd.ts')
    case 'bmp':
      return import('../../../../src/codec-entries/bmp.ts')
    case 'webp':
      return import('../../../../src/codec-entries/webp.ts')
    case 'dng':
      return import('../../../../src/scientific/formats/dng/header.ts')
  }
}

// Read only verified output. Basic can write ASCII fields in EXIF and the rest in XMP.
async function written(file: ConvertResult) {
  const codec =
    file.mimeType === 'image/jpeg'
      ? (await import('../../../../src/codec-entries/jpeg.ts')).jpegCodec
      : file.mimeType === 'image/avif'
        ? (await import('../../../../src/codec-entries/avif.ts')).avifCodec
        : (await import('../../../../src/codec-entries/webp.ts')).webpCodec
  const saved = await codec.preservedMetadata?.(new MemorySource(file.bytes), defaultImageLimits, {
    icc: false,
    exif: true,
    xmp: true,
  })
  const values: string[] = []
  if (saved?.exif) {
    const { basicExif } = await import('../../../../src/codecs/jpeg-credits.ts')
    const labels = new Map([
      [271, 'Make'],
      [272, 'Model'],
      [315, 'Creator'],
      [0x8298, 'Copyright'],
      [0x9003, 'Time'],
      [0x9011, 'UTC offset'],
      [0x9291, 'Fraction of a second'],
    ])
    for (const { tag, bytes } of basicExif(saved.exif, () => {})) {
      const label = labels.get(tag)
      if (label) values.push(`${label} · ${new TextDecoder().decode(bytes.subarray(0, -1))}`)
    }
  }
  const { readXmp } = await import('../../../../src/photo-metadata.ts')
  const packet = await readXmp(file.bytes)
  if (packet) {
    const { parseBoundedXml } = await import('../../../../src/xmp-xml.ts')
    function read(node: ReturnType<typeof parseBoundedXml>, label = '') {
      const next =
        node.localName === 'creator' ? 'Creator' : node.localName === 'rights' ? 'Copyright' : label
      if (node.text) values.push(`${next || node.localName} · ${node.text}`)
      for (const child of node.children) read(child, next)
    }
    read(parseBoundedXml(new TextEncoder().encode(packet)))
  }
  return values
}

export function failureMessage(error: unknown) {
  const input = error instanceof ImageError ? error.details?.input : undefined
  switch (input) {
    case 'empty':
      return 'This file is empty. Download it again or choose another picture.'
    case 'html':
      return 'This is a web page. Save the image itself and try again.'
    case 'archive':
      return 'This looks like an archive, such as a ZIP or a Word document. Open it and save the picture separately.'
    case 'compound':
      return 'This may be an older Word document. Open the document and save the picture separately.'
    case 'video':
      return 'This is a video. Save one frame as a picture and try again.'
    case 'audio':
      return 'This is an audio file. Choose a picture, such as the album cover.'
    case 'media':
      return 'This looks like audio or video. Choose a cover image or a still frame.'
    case 'text':
      return error instanceof Error ? error.message : 'Choose a picture instead of text.'
    default:
      return `Could not make these copies. ${error instanceof Error ? error.message : 'Choose another picture.'}`
  }
}

export interface Report {
  svg: boolean
  recover?: boolean
  source: SourceDescription
  inputFormat: string
  facts: string[]
  parts: Part[]
  outputs: Output[]
  original: Blob
  comparison?: Blob
  still?: Blob
  mode:
    | 'drawing'
    | 'browser'
    | 'handler'
    | 'extra'
    | 'file'
    | 'memory'
    | 'signature'
    | 'detail'
    | 'gps'
  divider?: boolean
  transparent?: boolean
  signature?: number[]
  alternate?: Blob
  jpegBytes?: number
  precise?: Blob
  embedded: { label: string; blob: Blob }[]
  checks?: readonly ConversionCheck[]
  written?: string[]
  format: Settings['format']
  losses: string[]
  cameraTagsRemoved?: boolean
  keepsAnimation?: boolean
  preview?: boolean
  tags?: string[]
  label: string
  message: string
  refused?: string
  reason: string
  required?: number
}
export type Reply =
  | { poster: Blob; frame: Blob; frames: number }
  | { stage: string }
  | { error: string }
  | { consent: true }
  | { report: Report }

function blob(bytes: Uint8Array, type: string) {
  return new Blob([Uint8Array.from(bytes)], { type })
}

// Remove only a complete JPEG header segment. Stop before compressed pixels.
function without(bytes: Uint8Array, marker: number, prefix: string) {
  const parts: Uint8Array<ArrayBuffer>[] = []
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
      parts.push(Uint8Array.from(bytes.subarray(start, i)))
      start = i + size + 2
    }
    i += size + 2
  }
  return new Blob([...parts, Uint8Array.from(bytes.subarray(start))], { type: 'image/jpeg' })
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
  const { source } = result
  const bytes = new Uint8Array(await file.arrayBuffer())
  result.parts = jpegParts(bytes)
  const last = result.outputs.at(-1)
  if (!last) return
  if (source.metadata.includes('position')) {
    const held = await jpegCodec.preservedMetadata?.(new BlobSource(file), defaultImageLimits)
    const gps = held?.exif && locationTags(held.exif)

    result.mode = 'gps'
    result.tags = gps?.tags ?? ['Position']
    result.label = 'Rename only'
    result.comparison = await browserView(file, last.width, last.height)
    result.message = 'Renaming the original leaves the position in the file.'
    return
  }
  if (source.color?.model === 'cmyk') {
    const stripped = without(bytes, 238, 'Adobe')
    if (stripped.size !== file.size) {
      result.label = 'Adobe marker removed'
      result.comparison = await browserView(
        new File([await stripped.arrayBuffer()], 'proof.jpg', { type: 'image/jpeg' }),
        last.width,
        last.height,
      )
      result.divider = true
      result.message =
        'Without the Adobe marker the browser has to guess how to read the four ink channels.'
      return
    }
  }
  if (source.orientation && source.orientation !== 1) {
    result.comparison = await preview(without(bytes, 225, 'Exif'))
    result.message =
      'The simple handler removes the orientation tag without applying it. The web copy applies it first.'
    result.label = 'Orientation tag removed'
    return
  }
  const gain = source.pictures.find((p) => p.role === 'gain-map')
  if (gain?.range) {
    const [start, end] = gain.range
    result.mode = 'extra'
    result.label = 'HDR gain map'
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
  const { readXmp } = await import('../../../../src/photo-metadata.ts')
  if (source.parts?.includes('motion')) {
    const start = source.pictures[0]?.range?.[1] ?? 0
    if (
      start > 0 &&
      start + 12 < file.size &&
      bytes[start - 2] === 255 &&
      bytes[start - 1] === 217 &&
      new TextDecoder().decode(bytes.subarray(start + 4, start + 8)) === 'ftyp'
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
      return
    }
  }
  const xmp = source.pictures.some((p) => p.role === 'depth')
    ? await readXmp(bytes).catch(() => undefined)
    : undefined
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
    result.message =
      'A flat copy loses the distance information used to blur the background. The web copies also leave it out.'
    return
  }
  if (source.metadata.includes('icc')) {
    // Compare the same JPEG decoder with and without the original profile.
    result.comparison = await preview(without(bytes, 226, 'ICC_PROFILE'))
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
  ctx.drawImage(bitmap, 77, 29, 90, 60, 0, 0, 720, 480)
  bitmap.close()
  return canvas.convertToBlob()
}

function describe(r: Report): Reply {
  const count = r.source.pages ?? 1
  const {
    declared,
    stored,
    width,
    height,
    orientation,
    bitDepth,
    frames,
    color,
    metadata,
    pictures,
    unchecked,
  } = r.source
  r.facts = [
    r.inputFormat,
    declared?.mimeTypeMatches === false && `Declared ${declared.mimeType}`,
    declared?.nameMatches === false && 'The file name does not match the format',
    !r.svg && stored ? `${stored.width} × ${stored.height} stored` : `${width} × ${height}`,
    color?.model?.toUpperCase(),
    color?.profile,
    color?.hdr && `HDR ${color.hdr}`,
    ...metadata.map((tag) => (tag === 'position' ? 'Position' : tag.toUpperCase())),
    pictures.length > 1 && `${pictures.length + (r.source.morePictures ?? 0)} pictures`,
    ...(r.source.parts ?? []),
    ...(unchecked?.map((label) => `Not checked · ${label}`) ?? []),
    orientation && orientation > 1 && `Orientation ${orientation}`,
    orientation && orientation > 1 && width && height && `${width} × ${height} upright`,
    bitDepth && `${bitDepth} bit${bitDepth === 1 ? '' : 's'} per channel`,
    r.source.hasAlpha && 'Alpha channel',
    count > 1 && `${count} pages`,
    frames > 1 && `${frames} frames`,
    ...r.facts,
  ].filter((value): value is string => typeof value === 'string' && value.length > 0)
  return { report: r }
}

export async function processFile(
  { file, settings, first }: RequestData,
  stage: (message: string) => void,
  showFrame: (message: Reply) => void,
): Promise<Reply> {
  const header = new Uint8Array(await file.slice(0, 65536).arrayBuffer())
  const identified = recognizeInputFormat(header)
  const heic = requiresOptIn(identified?.registeredFormat)
  const svg = identified?.name === 'SVG'
  if (heic && !settings.heic) return { consent: true }
  const codec = heic
    ? (await import('../../../../src/codec-entries/experimental/heic.ts')).experimentalHeicCodec
    : undefined
  const { options } = job(settings)
  const args = codec ? { ...options, codecs: [codec] } : options
  if (svg && file.size > 1048576) return { error: 'Choose an SVG file up to 1 MiB.' }
  const input = svg
    ? (await import('../../../../src/svg/index.ts')).rasterizeSvg(await file.text(), {
        limits: options.limits,
      })
    : file
  stage('Checking memory')
  let { recipes } = job(settings)
  let plan = await explainConvertMany(input, recipes, args)
  const source = plan.outputs.large?.source
  if (!source) throw Error('Could not read this picture.')
  const { width, height, bitDepth: bits, frames, pages = 1 } = source
  const format = source.format
  if (width * height > options.limits.maxPixels)
    throw Error('This picture exceeds the 32 million pixel limit.')
  if (frames > 100 || width * height * frames > 64000000)
    throw Error('Too many pixels across the frames for this preview.')
  if (first && (pages > 1 || (width * height > 8000000 && format === 'jpeg'))) {
    settings = pages > 1 ? { ...settings, frame: 1 } : { ...settings, format: 'jpeg' }
    recipes = job(settings).recipes
    plan = await explainConvertMany(input, recipes, args)
  }
  const facts: string[] = []
  const result: Report = {
    svg,
    source,
    // The type comes from the bytes, not from the name of the file.
    original: file.slice(0, file.size, source.mimeType),
    inputFormat: svg
      ? 'SVG'
      : format === 'webp'
        ? 'WebP'
        : source.mimeType === 'image/heic'
          ? 'HEIC'
          : format.toUpperCase(),
    facts,
    outputs: [],
    parts: [],
    reason: plan.managedMemory.reason,
    label: '',
    message: '',
    mode: 'handler',
    embedded: [],
    losses: [],
    format: settings.format,
  }
  if (width * height > 8000000 && format === 'jpeg') {
    result.mode = 'memory'
    result.label = 'One RGBA buffer'
    result.message =
      'Compare one RGBA buffer at four bytes per pixel with the upper bound for the copies.'
  } else if (source.kind === 'layers') {
    result.message = 'A flat preview loses the separate layers. Keep the original for editing.'
  }
  const memory = plan.managedMemory
  if (memory.requiredBytes !== undefined) result.required = memory.requiredBytes
  if (settings.limit && memory.status !== 'fits') {
    result.refused =
      memory.status === 'over'
        ? 'These copies exceed this limit.'
        : 'The library cannot confirm this limit. No copies were made.'
    return describe(result)
  }
  stage('Making and checking the copies')
  // Show the actual first frame while encoding the complete animation.
  const cover =
    format === 'png' && frames > 1 ? await poster(file).catch(() => undefined) : undefined
  if (cover && first) {
    const frame = await preview(file, 0).catch(() => undefined)
    if (frame) showFrame({ poster: cover, frame, frames })
  }
  let files: Record<string, ConvertResult>
  try {
    files = await convertMany(input, recipes, args)
  } catch (error) {
    if (
      format === 'jpeg' &&
      error instanceof ImageError &&
      error.details?.suggested?.tolerantDecoding === 'partial' &&
      !settings.partial
    ) {
      const { rows, height } = error.details
      result.recover = true
      result.refused = 'The JPEG is damaged. Ask for a complete file.'
      result.message =
        rows && height
          ? `The reader could open ${rows} of ${height} rows. Missing rows may look gray.`
          : 'A partial picture may have missing detail or incorrect colors.'
      return describe(result)
    }
    throw error
  }
  const finished = files.large
  if (!finished?.source || !finished.checks) throw Error('Missing file checks.')
  result.source = finished.source
  result.checks = finished.checks
  if (settings.metadata === 'basic') result.written = await written(finished)
  for (const [name, f] of Object.entries(files)) {
    if (name !== 'large' && (name === 'small' ? files.medium : finished)?.width === f.width)
      continue
    result.outputs.push({
      name,
      width: f.width,
      height: f.height,
      blob: blob(f.bytes, f.mimeType),
      checks: f.checks ?? [],
      changes: f.changes.map((c) => c.message),
    })
  }
  stage('Comparing the pictures')
  const largest = result.outputs.at(-1)
  // Only the adapter interprets conversion changes. The page renders facts.
  const changes = finished.changes
  result.cameraTagsRemoved =
    source.metadata.includes('exif') &&
    finished.checks.some((c) => c.name === 'metadata' && c.actual === 'none')
  for (const c of changes) {
    if (format === 'dng' && c.code === 'LEVEL_USED') {
      result.preview = true
      result.losses.push('Raw sensor data')
    } else if (c.code === 'RESIZED') result.losses.push('Full resolution')
    else if (c.code === 'COLOR_CONVERTED' && source.color?.model === 'cmyk')
      result.losses.push('CMYK channels')
    else if (c.code === 'LOSSY_ENCODING')
      result.losses.push('Lossy compression can remove fine detail.')
    else if (c.code === 'PRECISION_REDUCED') result.losses.push('Extra precision')
    else if (c.code === 'ALPHA_FLATTENED') result.losses.push('Transparency')
    else if (c.code === 'LAYERS_MERGED') result.losses.push('Editable layers')
    else if (c.code === 'FRAMES_DROPPED')
      result.losses.push(pages > 1 ? 'Other pages' : 'Other frames')
    else if (c.loss === 'metadata' || c.loss === 'pictures' || c.loss === 'time')
      result.losses.push(c.message)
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
    if (codec && source.pictures.some((p) => p.role === 'preview')) {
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
    if (source.kind === 'layers') {
      for (const [index, layer] of source.pictures
        .filter((p) => p.role === 'layer')
        .slice(0, 6)
        .entries()) {
        if (layer.dataset === undefined) continue
        const out = await convert(
          file,
          { format: 'png', dataset: layer.dataset, width: 180, height: 140 },
          { limits: jobLimits },
        )
        result.embedded.push({
          label: `Layer ${index + 1}`,
          blob: blob(out.bytes, out.mimeType),
        })
      }
    }
    if (format === 'dng') {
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
      result.message =
        changes.find((c) => c.code === 'LEVEL_USED' || c.code === 'VALUES_TO_COLORS')?.message ?? ''
    }
    if (format === 'jpeg')
      await jpegDetails(file, result).catch(() => facts.push('Extra pictures not fully checked'))
    if (pages > 1) {
      for (let i = 0; i < Math.min(6, pages); i++)
        result.embedded.push({
          label: `Page ${i + 1}`,
          blob: i === (settings.frame ?? 1) ? largest.blob : await preview(file, i),
        })
      result.message = 'A single copy saves one page. Choose a page below.'
    } else if (format === 'png' && frames > 1) {
      if (cover) {
        result.label = 'Poster only'
        result.comparison = cover
        facts.push('Separate poster')
        result.message = `Reading the poster misses all ${frames} frames. ${result.keepsAnimation ? 'The web copy keeps the animation.' : 'This copy saves one frame.'}`
      }
    } else if (format === 'png' && bits === 16 && width && height && width * height <= 2000000) {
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
      format === 'png' &&
      !source.hasAlpha &&
      width &&
      height &&
      width >= 1200 &&
      height >= 600 &&
      width * height <= 5000000 &&
      settings.format !== 'jpeg' &&
      (result.outputs[0]?.width ?? 0) >= 167 &&
      (result.outputs[0]?.height ?? 0) >= 89
    ) {
      const sample = result.outputs[0]
      if (!sample) throw Error('No small copy')
      // A JPEG of the same width often needs more bytes than the WebP copy.
      let room = 1
      const jpeg = () =>
        convert(
          file,
          {
            format: 'jpeg',
            width: sample.width,
            maxBytes: Math.floor(sample.blob.size * room),
          },
          { limits: jobLimits },
        )
      let other = await jpeg()
      while (other.width !== sample.width && room < 2) {
        room += 0.25
        other = await jpeg()
      }
      if (other.width === sample.width && other.height === sample.height) {
        result.mode = 'detail'
        result.jpegBytes = other.bytes.length
        result.comparison = await detail(blob(other.bytes, other.mimeType))
        result.alternate = await detail(sample.blob)
        result.label = 'Detail of the small JPEG copy'
        result.message = `${room === 1 ? 'The small web copy sets the JPEG byte limit.' : 'A JPEG of this width needs more bytes than the small web copy.'} Compare the same 90 × 60 pixels in both.`
      }
    } else if (source.hasAlpha && settings.format !== 'jpeg') {
      const bitmap = await createImageBitmap(largest.blob)
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0)
        const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data
        let clear = false
        let soft = 0
        for (let i = 3; i < pixels.length; i += 4) {
          const alpha = pixels[i]
          if (alpha === 0) clear = true
          else if (alpha !== 255) soft++
        }
        if (clear || soft) {
          ctx.globalCompositeOperation = 'destination-over'
          ctx.fillStyle = 'black'
          ctx.fillRect(0, 0, bitmap.width, bitmap.height)
          result.comparison = await canvas.convertToBlob()
          result.transparent = true
          result.divider = true
          result.label = 'Black background'
          result.message = soft
            ? `A black background hides the transparency. The largest web copy has ${soft.toLocaleString('en-US')} partly transparent pixels.`
            : 'A simple upload handler fills clear pixels with black. The web copy keeps them transparent.'
        }
      }
      bitmap.close()
    }
    if (
      format === 'webp' &&
      (source.declared?.mimeTypeMatches === false || source.declared?.nameMatches === false) &&
      (source.declared.mimeType === 'image/jpeg' || /\.jpe?g$/i.test(file.name))
    ) {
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
  }
  if (result.mode === 'memory' && result.required === undefined)
    result.message =
      'One RGBA buffer uses four bytes per pixel. The library cannot bound these copies.'
  if (format === 'bmp') {
    result.mode = 'file'
    result.label = 'Keep the original'
    result.message = 'Compare the space taken by the original and the largest web copy.'
  }
  if (svg) {
    result.message = `We drew the SVG at ${width} × ${height} pixels. ${result.message}`.trim()
    if (!result.comparison) {
      const drawn = await convert(
        input,
        { format: 'png', width: largest.width },
        { limits: options.limits },
      )
      result.comparison = blob(drawn.bytes, 'image/png')
      result.mode = 'drawing'
      result.label = 'Before encoding'
    }
  }
  const damage = changes.find((c) => c.code === 'SOURCE_SHORTENED')
  if (damage) {
    result.message = damage.message
    result.losses.push('Detail in the damaged area')
    // createImageBitmap refuses a cut file that <img> can still show in part.
    result.mode = 'browser'
    result.label = ''
    result.comparison = file
  }
  if (!svg && !result.comparison && result.mode === 'handler') {
    result.mode = 'browser'
    result.label = ''
    const native = await browserView(file, largest.width, largest.height).catch(() => undefined)
    if (native) result.comparison = native
  }
  return describe(result)
}
