import { type ImageSource, SourceReader } from '../source.ts'
import { inflateBytes } from '../stream-inflate.ts'
import { ascii, uint16BigEndian, uint32BigEndian } from './helpers.ts'
import { isSrgbGamma, MAX_ICC_PROFILE_BYTES } from './icc.ts'
import { exifFacts, xmpFacts } from './photo-upload-metadata.ts'
import { checkTable, type Inventory, maxEntries, view } from './upload-metadata.ts'

function chromaticities(values: number[], gamma: number | undefined) {
  const coordinates = values.join(',')
  const gamut =
    coordinates === '31270,32900,64000,33000,30000,60000,15000,6000'
      ? 'sRGB'
      : coordinates === '31270,32900,68000,32000,26500,69000,15000,6000'
        ? 'Display P3'
        : coordinates === '31270,32900,70800,29200,17000,79700,13100,4600'
          ? 'BT.2020'
          : undefined
  if (gamma === 100000 && gamut) return `Linear ${gamut}`
  if (gamma === 45455 && gamut && gamut !== 'sRGB') return gamut
  if (gamma) return `${gamut ? `${gamut} ` : ''}gamma ${gamma / 100000}`
  return gamut
}

/** Chunk lengths let us step over compressed frames, including a separate APNG poster. */
export async function pngFacts(facts: Inventory, source: ImageSource) {
  let at = 8
  let idat = false
  let gamma: number | undefined
  let cicp: number[] | undefined
  let srgb = false
  let colors: number[] = []
  let profile = false
  for (let i = 0; i < maxEntries; i++) {
    const header = await source.read(at, 8)
    const length = uint32BigEndian(header, 0)
    const type = ascii(header, 4, 4)
    const start = at + 8
    at = start + length + 4
    checkTable(at <= source.size)
    if (type === 'cICP' || type === 'gAMA') checkTable(length === 4)
    if (type === 'cHRM') checkTable(length === 32)
    if (type === 'sRGB') checkTable(length === 1)
    if (type === 'IEND') checkTable(length === 0)
    if (type === 'IDAT') idat = true
    if (type === 'fcTL') {
      checkTable(length === 26)
      if (!facts.delays.length && idat) facts.add({ ...facts.main, role: 'preview' })
      const delay = await source.read(start + 20, 4)
      facts.delays.push((1000 * uint16BigEndian(delay, 0)) / (uint16BigEndian(delay, 2) || 100))
    }
    if (type === 'eXIf') exifFacts(facts, await source.read(start, length), start)
    if (type === 'iCCP') {
      facts.metadata.add('icc')
      if (profile) continue
      profile = true
      const data = await source.read(start, length)
      const separator = data.indexOf(0)
      checkTable(separator > 0 && separator <= 79 && data[separator + 1] === 0)
      facts.icc(
        await inflateBytes(
          data.subarray(separator + 2),
          'deflate',
          MAX_ICC_PROFILE_BYTES,
          'PNG iCCP',
        ),
        'matching',
      )
    }
    if (type === 'sRGB') srgb = true
    if (type === 'cICP') {
      const data = await source.read(start, 4)
      cicp = [data[0] ?? 2, data[1] ?? 2]
    }
    if (type === 'gAMA') gamma = uint32BigEndian(await source.read(start, 4), 0)
    if (type === 'cHRM') {
      const data = await source.read(start, 32)
      colors = Array.from({ length: 8 }, (_, j) => uint32BigEndian(data, 4 * j))
    }
    if (['tEXt', 'zTXt', 'iTXt'].includes(type)) {
      const data = await source.read(start, Math.min(length, 81))
      const name = ascii(data, 0, Math.max(0, data.indexOf(0)))
      if (name === 'XML:com.adobe.xmp' || /^Raw profile type xmp/iu.test(name))
        facts.metadata.add('xmp')
      else if (/^Raw profile type (exif|APP1)/iu.test(name)) facts.metadata.add('exif')
      else if (/^Raw profile type iptc/iu.test(name)) facts.metadata.add('iptc')
      else if (/^Raw profile type ic[cm]/iu.test(name)) facts.metadata.add('icc')
      else facts.metadata.add('comment')
    }
    if (type === 'IEND') {
      if (at < source.size) facts.parts.add('trailing-data')
      if (!profile) {
        facts.profile = srgb ? 'sRGB' : chromaticities(colors, gamma)
        // The reader needs gAMA. Without cHRM it takes the usual gamma of 1/2.2 as sRGB.
        facts.converted = !srgb && !!gamma && (!!colors.length || !isSrgbGamma(gamma / 100000))
      }
      if (cicp) facts.color(cicp[0] ?? 2, cicp[1] ?? 2)
      return
    }
  }
  facts.unchecked.add('PNG chunks')
}

export async function webpFacts(facts: Inventory, source: ImageSource) {
  const end = 8 + view(await source.read(0, 12)).getUint32(4, true)
  checkTable(end <= source.size)
  if (end < source.size) facts.parts.add('trailing-data')
  let at = 12
  for (let i = 0; at < end; i++) {
    checkTable(i < maxEntries)
    const header = await source.read(at, 8)
    const length = view(header).getUint32(4, true)
    const type = ascii(header, 0, 4)
    const start = at + 8
    at = start + length + (length & 1)
    checkTable(start + length <= end)
    if (type === 'EXIF') exifFacts(facts, await source.read(start, length), start)
    if (type === 'ICCP') facts.icc(await source.read(start, length))
    if (type === 'XMP ') xmpFacts(facts, await source.read(start, length))
    if (type === 'ANMF') {
      checkTable(length >= 16)
      facts.delays.push(view(await source.read(start + 12, 4)).getUint32(0, true) & 0xffffff)
    }
  }
}

export async function gifFacts(facts: Inventory, source: ImageSource) {
  const reader = new SourceReader(source, 10, 4096)
  function palette(packed: number) {
    if (packed & 128) reader.skip(3 * (2 << (packed & 7)))
  }
  const packed = await reader.readByte()
  reader.skip(2)
  palette(packed)
  let left = maxEntries
  while (--left >= 0) {
    const marker = await reader.readByte()
    let profile: Uint8Array[] | undefined
    if (marker === 0x3b) {
      if (reader.position < source.size) facts.parts.add('trailing-data')
      return
    }
    if (marker === 0x2c) {
      reader.skip(8)
      palette(await reader.readByte())
      reader.skip(1)
    } else {
      checkTable(marker === 0x21)
      const label = await reader.readByte()
      if (label === 0xfe || label === 1) facts.metadata.add('comment')
      if (label === 0xff) {
        const size = await reader.readByte()
        const app = ascii(await reader.read(size), 0, size)
        if (app === 'XMP DataXMP') facts.metadata.add('xmp')
        if (app === 'ICCRGBG1012') {
          facts.metadata.add('icc')
          profile = []
        }
      }
    }
    let total = 0
    while (--left >= 0) {
      const size = await reader.readByte()
      if (!size) break
      if (profile) {
        total += size
        checkTable(total <= MAX_ICC_PROFILE_BYTES)
        profile.push(Uint8Array.from(await reader.read(size)))
      } else reader.skip(size)
    }
    if (profile && left >= 0) {
      const bytes = new Uint8Array(total)
      let at = 0
      for (const part of profile) {
        bytes.set(part, at)
        at += part.length
      }
      // The reader keeps the palette as it is.
      facts.icc(bytes, false)
    }
  }
  facts.unchecked.add('GIF blocks')
}
