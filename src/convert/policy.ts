import { throwIfAborted } from '../abort.ts'
import type { ImageCodec, PreservedMetadata } from '../codec.ts'
import { basicExif } from '../codecs/jpeg-credits.ts'
import { convertedPixelColorSemantics, convertPixelBlocks } from '../convert.ts'
import { ImageError, invalidInput, unsupportedOperation } from '../errors.ts'
import { decoderFor, savedEncoder } from '../host-globals.ts'
import { imageLimits } from '../inspect/limits.ts'
import { basicDirectory } from '../photo-tags.ts'
import type { Change, PictureFormat } from '../programs/types.ts'
import { readExactly, SourceReader } from '../source.ts'
import { type BoundedXmlElement, parseBoundedXml } from '../xmp-xml.ts'
import type { Picture } from './encode.ts'
import { containers, type Held, heldMetadata } from './metadata.ts'
import type { Plan } from './photo.ts'
import { change, metadataChanges } from './report.ts'
import type { Upload } from './upload.ts'

const utf8 = savedEncoder()
const maxPacket = 1_048_576
const maxCreators = 8
const clean = (value?: string) => {
  if (!value) return
  const text = value.replace(/[\p{Cc}\p{Cf}\ufffe\uffff]+/gu, ' ').trim()
  return Array.from(text.slice(0, 513)).slice(0, 256).join('') || undefined
}
const malformed = () =>
  invalidInput('The photo metadata is damaged or ambiguous. Use metadata: "none".')

interface Fields {
  make?: string | undefined
  model?: string | undefined
  creators?: string[] | undefined
  credit?: string | undefined
  rights?: string | undefined
  time?: string | undefined
}

function capture(value?: string) {
  const parts = value?.match(
    /^(\d{4})-(\d\d)-(\d\d)T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(\.\d{1,9})?(Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)?$/u,
  )
  if (!parts) return
  const [, year, month, day] = parts
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
  if (
    !Number(year) ||
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day)
  )
    return
  return value?.replace(/Z$/u, '+00:00')
}

function fromExif(bytes: Uint8Array): Fields {
  const text = new Map<number, string>()
  for (const { tag, bytes: field } of basicExif(bytes)) {
    const value = decoderFor('utf-8', { fatal: true })
      .decode(field.subarray(0, -1))
      .replace(/\0+$/u, '')
    if (value.includes('\0') && (tag !== 0x8298 || value.split('\0').length > 2)) throw malformed()
    text.set(tag, value)
  }
  const artist = clean(text.get(315))
  const original = text.get(0x9003)?.replace(/^(\d{4}):(\d\d):(\d\d) /u, '$1-$2-$3T')
  const fraction = text.get(0x9291)?.trim()
  const offset = text.get(0x9011)?.trim()
  return {
    make: clean(text.get(271)),
    model: clean(text.get(272)),
    creators: artist ? [artist] : undefined,
    rights: clean(text.get(0x8298)),
    time:
      original &&
      capture(
        original +
          (fraction && /^\d+$/u.test(fraction) ? `.${fraction.slice(0, 9)}` : '') +
          (offset ?? ''),
      ),
  }
}

const rdf = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const dc = 'http://purl.org/dc/elements/1.1/'
const photoshop = 'http://ns.adobe.com/photoshop/1.0/'
const tiff = 'http://ns.adobe.com/tiff/1.0/'
const exif = 'http://ns.adobe.com/exif/1.0/'

function fromXmp(bytes: Uint8Array): Fields {
  const root = parseBoundedXml(bytes)
  const is = (e: BoundedXmlElement, name: string) => e.namespace === rdf && e.localName === name
  const graphs = is(root, 'RDF')
    ? [root]
    : root.namespace === 'adobe:ns:meta/' && root.localName === 'xmpmeta'
      ? root.children.filter((e) => is(e, 'RDF'))
      : []
  if (graphs.length !== 1) throw malformed()
  const descriptions = graphs.flatMap((g) =>
    g.children.filter(
      (e) =>
        is(e, 'Description') &&
        !e.attributes.some((a) => a.namespace === rdf && a.localName === 'about' && a.value),
    ),
  )
  function values(namespace: string, name: string, collection?: 'Seq' | 'Alt') {
    const matches = descriptions.flatMap((d) =>
      [...d.attributes, ...d.children].filter(
        (a) => a.namespace === namespace && a.localName === name,
      ),
    )
    if (matches.length > 1) throw malformed()
    const item = matches[0]
    if (!item) return []
    if ('value' in item) return [item.value]
    if (!item.children.length) return [item.text]
    const list = item.children[0]
    if (
      !collection ||
      !list ||
      !is(list, collection) ||
      item.children.length !== 1 ||
      item.text.trim()
    )
      throw malformed()
    const entries = list.children.filter((e) => is(e, 'li') && !e.children.length)
    if (entries.length !== list.children.length) throw malformed()
    if (collection === 'Seq') return entries.map((e) => e.text)
    const rights = entries.filter((e) =>
      e.attributes.some(
        (a) =>
          a.namespace === 'http://www.w3.org/XML/1998/namespace' &&
          a.localName === 'lang' &&
          a.value === 'x-default',
      ),
    )
    if (rights.length > 1) throw malformed()
    return rights.map((e) => e.text)
  }
  const creators = values(dc, 'creator', 'Seq')
    .flatMap((v) => clean(v) ?? [])
    .slice(0, maxCreators)
  return {
    creators: creators.length ? creators : undefined,
    rights: clean(values(dc, 'rights', 'Alt')[0]),
    credit: clean(values(photoshop, 'Credit')[0]),
    make: clean(values(tiff, 'Make')[0]),
    model: clean(values(tiff, 'Model')[0]),
    time:
      capture(values(exif, 'DateTimeOriginal')[0]) ?? capture(values(photoshop, 'DateCreated')[0]),
  }
}

/** A Photoshop APP13 resource holds IIM datasets. Only ESC % G declares UTF-8. */
function fromIim(data: Uint8Array): Fields {
  const fields = new Map<number, Uint8Array[]>()
  let unicode = false
  for (let p = 0; p < data.length; ) {
    if (data[p] !== 28 || p + 5 > data.length) throw malformed()
    const record = data[p + 1],
      tag = data[p + 2] ?? 0
    const size = (data[p + 3] ?? 0) * 256 + (data[p + 4] ?? 0)
    p += 5
    if (size >= 32768 || p + size > data.length) throw malformed()
    const bytes = data.subarray(p, p + size)
    p += size
    if (record === 1 && tag === 90) {
      if (unicode || size !== 3 || bytes[0] !== 27 || bytes[1] !== 37 || bytes[2] !== 71)
        throw malformed()
      unicode = true
    }
    if (record !== 2 || ![55, 60, 80, 110, 116].includes(tag)) continue
    const all = fields.get(tag) ?? []
    if (all.length && tag !== 80) throw malformed()
    if (all.length < maxCreators) all.push(bytes)
    fields.set(tag, all)
  }
  const decode = (bytes?: Uint8Array) => {
    if (!bytes || (!unicode && bytes.some((b) => b > 127))) return
    return clean(decoderFor('utf-8', { fatal: true }).decode(bytes))
  }
  const field = (tag: number) => decode(fields.get(tag)?.[0])
  const date = field(55)?.replace(/^(\d{4})(\d\d)(\d\d)$/u, '$1-$2-$3')
  const time = field(60)
    ?.replace(/^(\d\d)(\d\d)(\d\d)/u, '$1:$2:$3')
    .replace(/([+-]\d\d)(\d\d)$/u, '$1:$2')
  const creators = fields.get(80)?.flatMap((b) => decode(b) ?? [])
  return {
    creators: creators?.length ? creators : undefined,
    credit: field(110),
    rights: field(116),
    time: date && time && capture(`${date}T${time}`),
  }
}

function resource(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let iim: Uint8Array | undefined
  for (let p = 14; p < bytes.length; ) {
    if (p + 7 > bytes.length || view.getUint32(p) !== 0x3842494d) throw malformed()
    const id = view.getUint16(p + 4)
    p += 7 + view.getUint8(p + 6)
    p += p % 2
    if (p + 4 > bytes.length) throw malformed()
    const length = view.getUint32(p)
    p += 4
    if (p + length > bytes.length) throw malformed()
    if (id === 0x0404) {
      if (iim) throw malformed()
      iim = bytes.subarray(p, p + length)
    }
    p += length + (length % 2)
  }
  return iim
}

async function pngPacket(bytes: Uint8Array, type: string) {
  const keyword = 'XML:com.adobe.xmp\0'
  if (!starts(bytes, keyword)) throw malformed()
  let p = keyword.length
  const compressed = type === 'zTXt' || (type === 'iTXt' && bytes[p] === 1)
  if (type === 'iTXt') {
    if (bytes[p++] !== Number(compressed) || bytes[p++] !== 0) throw malformed()
    for (let i = 0; i < 2; i++) {
      p = bytes.indexOf(0, p) + 1
      if (!p) throw malformed()
    }
  } else if (compressed && bytes[p++] !== 0) throw malformed()
  if (!compressed) return bytes.subarray(p)
  const { inflateWebPng } = await import('../codecs/png-inflate.ts')
  async function* chunks() {
    for (let i = p; i < bytes.length; i += 1024) yield Uint8Array.from(bytes.subarray(i, i + 1024))
  }
  const packet = new Uint8Array(maxPacket)
  let size = 0
  for await (const chunk of inflateWebPng(chunks(), maxPacket)) {
    packet.set(chunk, size)
    size += chunk.length
  }
  return packet.subarray(0, size)
}

const starts = (bytes: Uint8Array, text: string) =>
  bytes.length >= text.length && String.fromCharCode(...bytes.subarray(0, text.length)) === text

async function sourceBlocks({ file: { codec, source, limits }, frame, signal }: Plan) {
  const { format } = codec
  const walk = containers[format]
  if (!walk) {
    const metadata = await codec.preservedMetadata?.(source, imageLimits(limits, codec), {
      ...signal,
      frame,
      exif: true,
      xmp: true,
      icc: false,
    })
    return { directory: metadata?.exif, packet: metadata?.xmp, iim: undefined }
  }
  let directory: Uint8Array | undefined
  let packet: Uint8Array | undefined
  let iim: Uint8Array | undefined
  let count = 0
  const reader = new SourceReader(source, 0, 4096)
  for await (const { start, length, kind, packed } of walk(reader, source.size)) {
    throwIfAborted(signal.signal)
    if (++count > 65536) throw malformed()
    if (kind === 'text' && format === 'jpeg') {
      if (length < 14 || (await readExactly(source, start - 3, 1, signal))[0] !== 0xed) continue
      const body = await readExactly(source, start, length, signal)
      if (!starts(body, 'Photoshop 3.0\0')) continue
      const bytes = resource(body)
      if (bytes && iim) throw malformed()
      if (bytes) iim = Uint8Array.from(bytes)
      continue
    }
    // The extension may hold a depth map. Only the primary packet supplies fields.
    if (format === 'jpeg' && kind === 'xmp' && packed) continue
    if (kind !== 'exif' && kind !== 'xmp') continue
    if (length > maxPacket) throw malformed()
    const body = Uint8Array.from(await readExactly(source, start, length, signal))
    if (kind === 'exif') {
      if (directory) throw malformed()
      directory = starts(body, 'Exif\0\0') ? body.subarray(6) : body
    } else {
      if (packet) throw malformed()
      if (format === 'jpeg') {
        const id = 'http://ns.adobe.com/xap/1.0/\0'
        if (!starts(body, id)) throw malformed()
        packet = body.subarray(id.length)
      } else if (format === 'png') {
        const type = String.fromCharCode(...(await readExactly(source, start - 4, 4, signal)))
        packet = await pngPacket(body, type)
      } else packet = body
    }
  }
  return { directory, packet, iim }
}

const escapeXml = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

function record({ make, model, time, creators, rights, credit }: Fields): PreservedMetadata {
  const tags = new Map<number, string>()
  const properties: string[] = []
  function field(name: string, tag: number, value?: string) {
    if (!value) return
    if (tag && /^[ -~]+$/u.test(value)) tags.set(tag, value)
    else properties.push(`<${name}>${escapeXml(value)}</${name}>`)
  }
  field('tiff:Make', 271, make)
  field('tiff:Model', 272, model)
  field('photoshop:Credit', 0, credit)
  if (time) {
    tags.set(0x9003, time.slice(0, 19).replaceAll('-', ':').replace('T', ' '))
    const fraction = time.match(/\.(\d+)/u)?.[1]
    const offset = time.match(/[+-]\d\d:\d\d$/u)?.[0]
    if (offset) tags.set(0x9011, offset)
    if (fraction) tags.set(0x9291, fraction)
  }
  if (creators?.length) {
    const first = creators[0]
    if (first && creators.length === 1 && /^[ -~]+$/u.test(first)) tags.set(315, first)
    else
      properties.push(
        '<dc:creator><rdf:Seq>' +
          creators.map((c) => `<rdf:li>${escapeXml(c)}</rdf:li>`).join('') +
          '</rdf:Seq></dc:creator>',
      )
  }
  if (rights) {
    if (/^[ -~]+$/u.test(rights)) tags.set(0x8298, rights)
    else
      properties.push(
        `<dc:rights><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(rights)}</rdf:li></rdf:Alt></dc:rights>`,
      )
  }
  const xml = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="${rdf}"><rdf:Description rdf:about="" xmlns:tiff="${tiff}" xmlns:photoshop="${photoshop}" xmlns:dc="${dc}">${properties.join('')}</rdf:Description></rdf:RDF></x:xmpmeta>`
  return {
    ...(tags.size && { exif: basicDirectory(tags) }),
    ...(properties.length && { xmp: utf8.encode(xml) }),
  }
}

async function basic(plan: Plan) {
  const { directory, packet, iim } = await sourceBlocks(plan)
  const camera = directory ? fromExif(directory) : {}
  const xmp = packet ? fromXmp(packet) : {}
  const iptc = iim ? fromIim(iim) : {}
  return record({
    make: camera.make ?? xmp.make,
    model: camera.model ?? xmp.model,
    time: camera.time ?? xmp.time ?? iptc.time,
    creators: xmp.creators ?? camera.creators ?? iptc.creators,
    rights: xmp.rights ?? camera.rights ?? iptc.rights,
    credit: xmp.credit ?? iptc.credit,
  })
}

function cannotKeep(reason: string): never {
  throw unsupportedOperation(`${reason} Use color: "srgb".`)
}

function srgbPrimaries(c: import('../codecs/icc.ts').RgbChromaticities) {
  return (
    c.whiteX === 0.3127 &&
    c.whiteY === 0.329 &&
    c.redX === 0.64 &&
    c.redY === 0.33 &&
    c.greenX === 0.3 &&
    c.greenY === 0.6 &&
    c.blueX === 0.15 &&
    c.blueY === 0.06
  )
}

async function sourceColor({
  file: { codec, source, metadata, limits },
  recipe,
  animated,
  signal,
}: Plan) {
  const { format } = codec
  const { colorSpace, bitDepth = 8, colorProfile } = metadata
  if (colorSpace === 'cmyk' || colorSpace === 'ycck') cannotKeep('CMYK needs conversion to RGB.')
  if (metadata.auxiliaryImages) cannotKeep('The source may have an HDR gain map.')
  if (colorProfile?.kind === 'nclx' && [16, 18].includes(colorProfile.transferCharacteristics))
    cannotKeep('HDR needs a display conversion.')
  if (animated && format === 'avif') cannotKeep('AVIF tracks may use different colors.')
  if (!['png', 'jpeg', 'webp', 'avif'].includes(format) || !codec.preservedMetadata)
    cannotKeep('This reader cannot check the source RGB profile.')
  if (
    bitDepth > 8 &&
    !(
      format === 'png' &&
      bitDepth === 16 &&
      (recipe.format === 'png' || (recipe.accept?.length === 1 && recipe.accept[0] === 'png'))
    )
  )
    cannotKeep('Only PNG to PNG keeps 16-bit RGB samples.')
  if (
    colorProfile?.kind === 'nclx' &&
    (![1, 2].includes(colorProfile.primaries) ||
      ![2, 13].includes(colorProfile.transferCharacteristics))
  )
    cannotKeep('The AVIF color signal needs a matching RGB profile.')
  const bounds = imageLimits(limits, codec)
  let icc: Uint8Array | undefined
  if (format === 'png') {
    const { parsePng } = await import('../codecs/png-metadata.ts')
    const png = await parsePng(source, bounds, 'header')
    const { colorSignal, gamma } = png
    icc = png.iccProfile
    if (
      (colorSignal.kind === 'cicp' &&
        (icc || colorSignal.value[0] !== 1 || colorSignal.value[1] !== 13)) ||
      (gamma !== undefined &&
        colorSignal.kind !== 'icc' &&
        colorSignal.kind !== 'srgb' &&
        Math.abs(gamma - 0.45455) > 0.0001) ||
      (colorSignal.kind === 'chromaticities' && !srgbPrimaries(colorSignal.value))
    )
      cannotKeep('The PNG color signal needs a matching RGB profile.')
  } else {
    icc = (await codec.preservedMetadata(source, bounds, { exif: false, icc: true, ...signal })).icc
  }
  if (!icc) {
    if (
      colorProfile?.kind === 'icc' ||
      (await heldMetadata(codec, source, bounds, 0, signal.signal)).icc
    )
      cannotKeep('The file has no usable RGB profile.')
    return
  }
  if (animated) cannotKeep('The animation encoder cannot carry the RGB profile.')
  if (recipe.format === 'gif' || (recipe.accept?.length === 1 && recipe.accept[0] === 'gif'))
    cannotKeep('GIF cannot carry the RGB profile.')
  const { parseRgbIccTransform, profileBackground, validatedProfile } = await import(
    '../codecs/icc.ts'
  )
  const { profileBytes, allTags } = validatedProfile(icc)
  const tagCount = new DataView(icc.buffer, icc.byteOffset, icc.byteLength).getUint32(128)
  if (profileBytes !== icc.length || tagCount !== allTags.size)
    cannotKeep('The ICC profile has extra bytes or duplicate tags.')
  const transform = parseRgbIccTransform(icc)
  if (recipe.background && transform.method !== 'matrix')
    cannotKeep('The ICC profile has no matrix for the background color.')
  return { background: recipe.background ? profileBackground(icc, recipe.background) : undefined }
}

export interface PhotoPolicy {
  readonly colorOutput?: 'preserve' | 'srgb'
  readonly allowOriginal: boolean
  apply(image: Picture, format: PictureFormat): Promise<Picture>
  changes(held: Held): readonly Change[]
}

/** Blend in profile space. Observe coverage before the alpha channel is removed. */
function withBackground(
  codec: ImageCodec,
  background: `#${string}`,
  observed: { transparent: boolean },
): ImageCodec {
  const decode = codec.createDecoder
  if (!decode) cannotKeep('The source cannot give RGB samples.')
  return {
    ...codec,
    async createDecoder(source, limits, options) {
      const input = await decode.call(codec, source, limits, options)
      const { width, height, capabilities, pixelFormat } = input
      if (pixelFormat !== 'rgba8' && pixelFormat !== 'rgba16') return input
      const format = pixelFormat === 'rgba8' ? 'rgb8' : 'rgb16'
      const colorSemantics = convertedPixelColorSemantics(input.colorSemantics, format)
      const alphaRemoval = { mode: 'background', background } as const
      return {
        width,
        height,
        capabilities,
        pixelFormat: format,
        ...(colorSemantics && { colorSemantics }),
        get damage() {
          return input.damage
        },
        decode(request) {
          return convertPixelBlocks(
            input.decode(request),
            pixelFormat,
            { format, alphaRemoval },
            request,
            undefined,
            format === 'rgb8',
            undefined,
            observed,
          )
        },
      }
    },
  }
}

function withTags(codec: ImageCodec, tags: PreservedMetadata, background?: string): ImageCodec {
  const create = codec.createEncoder
  if (!create) throw unsupportedOperation('This format has no picture encoder.')
  return {
    ...codec,
    createEncoder(sink, request) {
      const options =
        background && codec.format === 'jpeg' && typeof request.options === 'object'
          ? { ...request.options, background }
          : request.options
      return create.call(codec, sink, {
        ...request,
        options,
        metadata: { ...request.metadata, ...tags },
      })
    },
  }
}

/** Check the selected source and recipe before copying bytes or opening an encoder for a trial. */
export async function preparePolicy(input: Upload): Promise<PhotoPolicy | undefined> {
  const recipe = 'plan' in input ? input.plan.recipe : input.request.recipe
  const keep = recipe.color === 'keep'
  if (!keep && recipe.metadata === undefined) return
  const select = recipe.metadata === 'basic'
  if (
    select &&
    (recipe.format === 'gif' || (recipe.accept?.length === 1 && recipe.accept[0] === 'gif'))
  )
    throw unsupportedOperation('GIF cannot carry basic metadata. Use PNG, JPEG, WebP or AVIF.')
  if (!('plan' in input)) {
    if (keep) cannotKeep('The source values need a display conversion.')
    if (select)
      throw unsupportedOperation(
        'Basic photo metadata needs a picture source. Use metadata: "none".',
      )
    return
  }
  const { plan, job } = input
  if (job.budget && (select || keep))
    throw unsupportedOperation(
      'The metadata and profile buffers have no managed memory bound. Use metadata: "none" and color: "srgb".',
    )
  if (select && plan.animated)
    throw unsupportedOperation(
      'Basic metadata requires a still picture. Choose a frame or use metadata: "none".',
    )
  const color = keep
    ? await sourceColor(plan).catch((error: unknown) => {
        throwIfAborted(job.signal)
        if (
          !(error instanceof ImageError) ||
          error.details?.missing ||
          error.code === 'LIMIT_EXCEEDED'
        )
          throw error
        if (error.code === 'UNSUPPORTED_OPERATION' && error.message.includes('color: "srgb"'))
          throw error
        return cannotKeep('The RGB profile is damaged or unsupported.')
      })
    : undefined
  const tags = select
    ? await basic(plan).catch((error: unknown) => {
        throwIfAborted(job.signal)
        if (
          error instanceof ImageError &&
          (error.details?.missing || error.code === 'LIMIT_EXCEEDED')
        )
          throw error
        throw malformed()
      })
    : {}
  const fresh = tags.exif || tags.xmp
  const observed = { transparent: false }
  if (color?.background && plan.size.resize?.fit === 'contain')
    plan.size.resize.background = color.background
  return {
    ...(color && { colorOutput: 'preserve' as const }),
    // A header walk cannot rule out comments between scans or data after the last frame.
    allowOriginal: recipe.metadata === undefined,
    async apply(image, format) {
      if (format === 'gif' && color) cannotKeep('GIF cannot carry the RGB profile.')
      if (format === 'gif' && select) throw unsupportedOperation('GIF cannot carry basic metadata.')
      if (fresh || (color?.background && plan.hasAlpha)) {
        const { outputCodec } = await import('./encode.ts')
        const { openPicture } = await import('./photo.ts')
        const { file } = plan
        observed.transparent = false
        const source =
          color?.background && plan.hasAlpha && format !== 'jpeg'
            ? withBackground(file.codec, color.background, observed)
            : file.codec
        const same = source.format === format
        const output = same ? source : await outputCodec(format, job.codecs, job.platform)
        const writer = withTags(output, tags, color?.background)
        // The original plan precedes upload preparation. The writer is local to these trials.
        image = await openPicture(
          { ...plan, file: { ...file, codec: same ? writer : source } },
          [format],
          { ...job, codecs: [writer] },
        )
      }
      return color ? image.keepIcc() : image
    },
    changes(held) {
      const changes = metadataChanges(color ? { ...held, icc: false } : held, !color)
      if (observed.transparent)
        changes.push(
          change('ALPHA_FLATTENED', `Transparent parts were filled with ${recipe.background}.`),
        )
      if (fresh) {
        const message = 'Rebuilt the photo metadata using only the selected basic fields.'
        return [
          ...changes.filter((c) => c.code !== 'METADATA_DROPPED'),
          change('METADATA_DROPPED', message),
        ]
      }
      return changes
    },
  }
}
