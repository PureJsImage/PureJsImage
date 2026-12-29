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

function fromExif(bytes: Uint8Array, damaged: () => void): Fields {
  const text = new Map<number, string>()
  for (const { tag, bytes: field } of basicExif(bytes, damaged)) {
    try {
      const value = decoderFor('utf-8', { fatal: true })
        .decode(field.subarray(0, -1))
        .replace(/\0+$/u, '')
      if (value.includes('\0') && (tag !== 0x8298 || value.split('\0').length > 2))
        throw malformed()
      text.set(tag, value)
    } catch {
      damaged()
    }
  }
  return cameraFields(text)
}

function cameraFields(text: ReadonlyMap<number, string>) {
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

/** Read only the selected TIFF page and its capture time. A TIFF can be much larger than EXIF. */
async function tiffCamera({ file, frame, signal }: Plan, damaged: () => void) {
  const { readTiffDocument } = await import('../codecs/tiff-read.ts')
  const doc = await readTiffDocument(file.source, {
    ...signal,
    ...imageLimits(file.limits, file.codec),
  })
  const page = doc.topLevelDirectories[doc.frameStarts[frame] ?? -1]
  if (!page) throw malformed()
  const text = new Map<number, string>()
  for (const tag of [271, 272, 315, 0x8298]) {
    try {
      const field = await page.getTag(tag, { ...signal, maxBytes: 4096 })
      if (field?.kind === 'ascii') text.set(tag, field.value)
      else if (field) damaged()
    } catch {
      damaged()
    }
  }
  try {
    const link = await page.getTag(0x8769, signal)
    if (link) {
      if (link.kind !== 'numbers' || link.values.length !== 1 || doc.bigTiff) throw malformed()
      const base = link.values[0]
      if (!base || base < 8) throw malformed()
      const read = async (at: number, length: number) => {
        const bytes = await doc.readBytes(at, length, { ...signal, maxBytes: 49152 })
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
      }
      const le = doc.littleEndian
      const count = (await read(base, 2)).getUint16(0, le)
      const table = await read(base + 2, count * 12)
      const seen = new Set<number>()
      for (let p = 0; p < table.byteLength; p += 12) {
        const tag = table.getUint16(p, le)
        if (![0x9003, 0x9011, 0x9291].includes(tag)) continue
        const size = table.getUint32(p + 4, le)
        if (seen.has(tag) || table.getUint16(p + 2, le) !== 2 || !size || size > 32) {
          text.delete(tag)
          seen.add(tag)
          damaged()
          continue
        }
        seen.add(tag)
        const offset = size <= 4 ? base + 2 + p + 8 : table.getUint32(p + 8, le)
        const data = await doc.readBytes(offset, size, { ...signal, maxBytes: 32 })
        if (data[size - 1] !== 0 || data.some((b) => b > 127)) throw malformed()
        text.set(tag, String.fromCharCode(...data.subarray(0, -1)))
      }
    }
  } catch {
    damaged()
  }
  return cameraFields(text)
}

async function sourceBlocks({ file: { codec, source }, signal }: Plan, damaged: () => void) {
  const { format } = codec
  const walk = containers[format]
  if (!walk) throw malformed()
  const seen = new Set<string>()
  let directory: Uint8Array | undefined
  let packet: Uint8Array | undefined
  let iim: Uint8Array | undefined
  let count = 0
  const reader = new SourceReader(source, 0, 4096)
  for await (const { start, length, kind, packed } of walk(reader, source.size)) {
    throwIfAborted(signal.signal)
    if (++count > 65536) throw malformed()
    try {
      if (kind === 'text' && format === 'jpeg') {
        if (length < 14 || (await readExactly(source, start - 3, 1, signal))[0] !== 0xed) continue
        const body = await readExactly(source, start, length, signal)
        if (!starts(body, 'Photoshop 3.0\0')) continue
        const bytes = resource(body)
        if (bytes && seen.has('iim')) throw malformed()
        if (bytes) seen.add('iim')
        if (bytes) iim = Uint8Array.from(bytes)
        continue
      }
      // The extension may hold a depth map. Only the primary packet supplies fields.
      if (format === 'jpeg' && kind === 'xmp' && packed) continue
      if (kind !== 'exif' && kind !== 'xmp') continue
      if (seen.has(kind) || length > maxPacket) throw malformed()
      seen.add(kind)
      const body = Uint8Array.from(await readExactly(source, start, length, signal))
      if (kind === 'exif') {
        directory = starts(body, 'Exif\0\0') ? body.subarray(6) : body
      } else {
        if (format === 'jpeg') {
          const id = 'http://ns.adobe.com/xap/1.0/\0'
          if (!starts(body, id)) throw malformed()
          packet = body.subarray(id.length)
        } else if (format === 'png') {
          const type = String.fromCharCode(...(await readExactly(source, start - 4, 4, signal)))
          packet = await pngPacket(body, type)
        } else packet = body
      }
    } catch {
      damaged()
      if (kind === 'exif') directory = undefined
      if (kind === 'xmp') packet = undefined
      if (kind === 'text') iim = undefined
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

export async function basicTags(plan: Plan, damaged: () => void): Promise<PreservedMetadata> {
  if (plan.animated || (plan.recipe.accept?.length === 1 && plan.recipe.accept[0] === 'gif'))
    return {}
  try {
    return await basic(plan, damaged)
  } catch {
    throwIfAborted(plan.signal.signal)
    damaged()
    return {}
  }
}

async function basic(plan: Plan, damaged: () => void) {
  const { codec, source, limits } = plan.file
  let camera: Fields = {},
    xmp: Fields = {},
    iptc: Fields = {}
  if (codec.format === 'tiff') {
    camera = await tiffCamera(plan, damaged)
  } else if (containers[codec.format]) {
    const { directory, packet, iim } = await sourceBlocks(plan, damaged)
    if (directory)
      try {
        camera = fromExif(directory, damaged)
      } catch {
        damaged()
      }
    if (packet)
      try {
        xmp = fromXmp(packet)
      } catch {
        damaged()
      }
    if (iim)
      try {
        iptc = fromIim(iim)
      } catch {
        damaged()
      }
  } else if (codec.preservedMetadata) {
    const options = { ...plan.signal, frame: plan.frame, icc: false }
    const bounds = imageLimits(limits, codec)
    try {
      const { exif } = await codec.preservedMetadata(source, bounds, { ...options, exif: true })
      if (exif) camera = fromExif(exif, damaged)
    } catch {
      damaged()
    }
    if (
      codec.format === 'heif' ||
      (codec.format === 'avif' && !plan.file.metadata.animation) ||
      codec.format === 'jpegxl'
    ) {
      try {
        const { xmp: packet } = await codec.preservedMetadata(source, bounds, {
          ...options,
          exif: false,
          xmp: true,
        })
        if (packet) xmp = fromXmp(packet)
      } catch {
        damaged()
      }
    }
  }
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
  throw unsupportedOperation(reason)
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

/** P3 uses the same white point, adaptation and transfer curve as sRGB. */
export async function displayP3Profile() {
  const { createPureJsImageSrgbIcc } = await import('../hdr/srgb-icc.ts')
  const { validatedProfile } = await import('../codecs/icc.ts')
  const profile = createPureJsImageSrgbIcc()
  const view = new DataView(profile.buffer)
  const { allTags } = validatedProfile(profile)
  // ICC permits an unset profile ID. The sRGB ID no longer applies.
  profile.fill(0, 84, 100)
  const description = allTags.get('desc')
  if (!description) throw malformed()
  const name = 'Display P3'
  view.setUint32(description.offset + 20, name.length * 2)
  profile.fill(0, description.offset + 28, description.offset + description.size)
  for (let i = 0; i < name.length; i++)
    view.setUint16(description.offset + 28 + 2 * i, name.charCodeAt(i))
  // D50-adapted columns of the Display P3 RGB to XYZ matrix.
  for (const [key, xyz] of [
    ['rXYZ', [0.515102, 0.241182, -0.001049]],
    ['gXYZ', [0.291965, 0.692236, 0.041882]],
    ['bXYZ', [0.157153, 0.066581, 0.784378]],
  ] as const) {
    const tag = allTags.get(key)
    if (!tag) throw malformed()
    for (const [i, value] of xyz.entries())
      view.setInt32(tag.offset + 8 + 4 * i, Math.round(value * 65536))
  }
  return profile
}

async function sourceColor({
  file: { codec, source, metadata, limits },
  recipe,
  frame,
  animated,
  signal,
}: Plan) {
  const { format } = codec
  const { colorSpace, colorProfile } = metadata
  if (colorSpace === 'cmyk' || colorSpace === 'ycck') cannotKeep('The source uses CMYK.')
  const numeric = colorProfile?.kind === 'nclx' ? colorProfile : undefined
  if (numeric && [16, 18].includes(numeric.transferCharacteristics))
    cannotKeep('The source uses an HDR transfer curve.')
  if (animated || (format === 'avif' && metadata.animation))
    cannotKeep('The animation cannot carry a single RGB profile.')
  if (!['png', 'jpeg', 'webp', 'avif', 'heif', 'tiff'].includes(format) || !codec.preservedMetadata)
    cannotKeep('This reader cannot check the source RGB profile.')
  const bounds = imageLimits(limits, codec)
  let icc: Uint8Array | undefined
  let generated = false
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
    icc = (
      await codec.preservedMetadata(source, bounds, { frame, exif: false, icc: true, ...signal })
    ).icc
  }
  if (!icc && numeric) {
    if (numeric.primaries === 12 && numeric.transferCharacteristics === 13) {
      generated = true
      icc = await displayP3Profile()
    } else if (
      ![1, 2].includes(numeric.primaries) ||
      ![2, 13].includes(numeric.transferCharacteristics)
    )
      cannotKeep('The color signal needs a matching RGB profile.')
  }
  if (!icc) {
    if (
      colorProfile?.kind === 'icc' ||
      (await heldMetadata(codec, source, bounds, 0, signal.signal)).icc
    )
      cannotKeep('The file has no usable RGB profile.')
    return
  }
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
  return {
    icc,
    generated,
    background: recipe.background ? profileBackground(icc, recipe.background) : undefined,
  }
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
  if (recipe.format === 'gif' && (select || keep))
    throw unsupportedOperation(
      'GIF cannot carry photo metadata or an RGB profile. Use metadata: "none" and color: "srgb".',
    )
  const plan = 'plan' in input ? input.plan : undefined
  const job = 'job' in input ? input.job : undefined
  let reason: string | undefined
  let omission: string | undefined
  const damaged = () => {
    throwIfAborted(job?.signal)
    omission = 'The camera tags are damaged. Left out the fields that could not be read safely.'
  }
  if (keep && !plan) reason = 'The source values need a display conversion.'
  const gif = recipe.accept?.length === 1 && recipe.accept[0] === 'gif'
  if (gif && keep) reason = 'GIF cannot carry the RGB profile.'
  if (gif && select) omission = 'GIF cannot carry camera tags.'
  const color =
    keep && plan && !gif
      ? await sourceColor(plan).catch((error: unknown) => {
          throwIfAborted(job?.signal)
          reason =
            error instanceof ImageError && error.code === 'UNSUPPORTED_OPERATION'
              ? error.message
              : 'The RGB profile is damaged or unsupported.'
          return undefined
        })
      : undefined
  if (select && !plan) omission = 'Data outputs do not carry camera tags.'
  if (select && plan?.animated) omission = 'Animated outputs do not carry camera tags.'
  const tags: PreservedMetadata = select && plan ? await basicTags(plan, damaged) : {}
  const converted: Change | undefined = reason
    ? {
        code: 'COLOR_CONVERTED',
        loss: 'color',
        because: 'color',
        message: `${reason} The output uses sRGB.`,
      }
    : undefined
  if (converted || (gif && select)) {
    // Keep the requested policy for the source description. Only the checked copy
    // used by this output's trials and saved recipe gets the effective settings.
    if ('plan' in input && input.job.describe)
      Object.assign(input, { plan: { ...input.plan, recipe: { ...recipe } } })
    if (converted) Object.assign(recipe, { color: 'srgb' })
    if (gif && select) Object.assign(recipe, { metadata: 'none' })
  }
  if (!('plan' in input)) {
    const changes = [...input.request.changes]
    if (converted) changes.push(converted)
    if (omission)
      changes.push({
        code: 'METADATA_DROPPED',
        loss: 'metadata',
        because: 'metadata',
        message: omission,
      })
    Object.assign(input.request, { changes })
    return
  }
  const fresh = tags.exif || tags.xmp
  const observed = { transparent: false }
  if (color?.background && plan?.size.resize?.fit === 'contain')
    plan.size.resize.background = color.background
  return {
    ...(color && { colorOutput: 'preserve' as const }),
    // A header walk cannot rule out comments between scans or data after the last frame.
    allowOriginal: recipe.metadata === undefined && !reason && !color?.generated,
    async apply(image, format) {
      if (!plan || !job || format === 'gif') return image
      if (fresh || color?.generated || (color?.background && plan.hasAlpha)) {
        const { outputCodec } = await import('./encode.ts')
        const { openPicture } = await import('./photo.ts')
        const { file } = plan
        observed.transparent = false
        const reader: ImageCodec = color?.generated
          ? {
              ...file.codec,
              async preservedMetadata() {
                return { icc: color.icc }
              },
            }
          : file.codec
        const source =
          color?.background && plan.hasAlpha && format !== 'jpeg'
            ? withBackground(reader, color.background, observed)
            : reader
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
      if (converted) {
        const profile = plan?.file.metadata.colorProfile
        if (profile?.kind === 'nclx' && [16, 18].includes(profile.transferCharacteristics))
          changes.push({
            code: 'HDR_TO_SDR',
            loss: 'color',
            because: 'color',
            from: profile.transferCharacteristics === 16 ? 'pq' : 'hlg',
            to: 'sdr',
            message: 'The output shows the SDR picture.',
          })
        changes.push(converted)
      }
      if (observed.transparent)
        changes.push(
          change('ALPHA_FLATTENED', `Transparent parts were filled with ${recipe.background}.`),
        )
      if (fresh || omission) {
        const message =
          omission ?? 'Rebuilt the photo metadata using only the selected basic fields.'
        return [
          ...changes.filter((c) => c.code !== 'METADATA_DROPPED'),
          change('METADATA_DROPPED', message),
        ]
      }
      return changes
    },
  }
}
