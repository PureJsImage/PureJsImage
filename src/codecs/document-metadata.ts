import type { PhotoMetadata } from '../inspect/discover.ts'
import type { ImageLimits } from '../limits.ts'
import type { ImageSource } from '../source.ts'
import { pngFacts } from './chunk-metadata.ts'
import { uint16BigEndian, uint32BigEndian } from './helpers.ts'
import { statesOtherColors } from './jpegxl-color-semantics.ts'
import { exifFacts, validCoordinate } from './photo-upload-metadata.ts'
import { checkTable, Inventory, maxEntries, maxMetadata, view } from './upload-metadata.ts'

export async function icoFacts(facts: Inventory, source: ImageSource, limits: ImageLimits) {
  const { parseDirectory, EntrySource } = await import('./ico.ts')
  const { entries, selected } = await parseDirectory(source, limits)
  let end = 0
  for (const entry of entries) {
    const { width, height, offset, length } = entry
    facts.add({
      role: entry === selected ? 'main' : 'preview',
      width,
      height,
      range: [offset, offset + length],
    })
    end = Math.max(end, offset + length)
  }
  if (end < source.size) facts.parts.add('trailing-data')
  for (const entry of entries) {
    if (!entry.png) continue
    const png = new Inventory(entry.width, entry.height)
    await pngFacts(png, new EntrySource(source, entry))
    for (const kind of png.metadata) facts.metadata.add(kind)
    for (const note of png.unchecked) facts.unchecked.add(note)
    if (entry === selected) Object.assign(facts, { profile: png.profile, converted: png.converted })
    for (const picture of png.pictures) {
      const { range } = picture
      facts.add(
        range ? { ...picture, range: [entry.offset + range[0], entry.offset + range[1]] } : picture,
      )
    }
  }
}

export async function psdFacts(
  facts: Inventory,
  source: ImageSource,
  limits: ImageLimits,
  metadata: PhotoMetadata,
) {
  const { openPsd } = await import('./psd.ts')
  const opened = await openPsd(source, limits)
  const { file } = opened
  facts.main = { role: 'main', width: file.width, height: file.height, dataset: 0 }
  const pictures =
    metadata.pictures ??
    (await (await import('./psd-pictures.ts')).listPictures(source, opened, limits, {})).pictures
  const first = pictures && pictures.count > 1 ? pictures.open(1) : undefined
  if (first?.role === 'thumbnail') {
    const { width, height } = first.metadata
    facts.add({ role: 'preview', width, height, dataset: 1 })
  }
  let page = await pictures?.layers?.(0)
  facts.layers = page?.count ?? 0
  while (page && facts.pictures.length < 63) {
    for (const { width, height, dataset } of page.items) {
      if (facts.pictures.length === 63) break
      facts.add({
        role: 'layer',
        ...(width && height && { width, height }),
        ...(dataset && { dataset }),
      })
    }
    if (!page.nextDataset || !page.items.length) break
    page = await pictures?.layers?.(page.nextDataset)
  }
  facts.more = Math.max(0, facts.layers - facts.pictures.filter((p) => p.role === 'layer').length)
  const { resource } = await import('./psd-file.ts')
  const icc = file.resources.get(resource.icc)
  if (icc) facts.icc(await source.read(icc.offset, icc.length))
  const exif = file.resources.get(resource.exif)
  if (exif) exifFacts(facts, await source.read(exif.offset, exif.length), exif.offset)
  if (file.resources.has(resource.xmp)) facts.metadata.add('xmp')
  if (file.resources.has(1028)) facts.metadata.add('iptc')
  if (file.resources.has(resource.thumbnail)) facts.metadata.add('thumbnail')
}

/** In a TIFF file the GPS directory and both rationals can be far apart. */
async function tiffPosition(source: ImageSource, at: number, little: boolean) {
  const count = view(await source.read(at, 2)).getUint16(0, little)
  const tags = view(await source.read(at + 2, 12 * count))
  const offsets = new Map<number, number>()
  for (let i = 0; i < tags.byteLength; i += 12) {
    const key = tags.getUint16(i, little)
    if (key < 1 || key > 4) continue
    checkTable(!offsets.has(key))
    const ref = key === 1 || key === 3
    checkTable(
      tags.getUint16(i + 2, little) === (ref ? 2 : 5) &&
        tags.getUint32(i + 4, little) === (ref ? 2 : 3),
    )
    if (ref) {
      checkTable(
        (key === 1 ? 'NS' : 'EW').includes(String.fromCharCode(tags.getUint8(i + 8))) &&
          !tags.getUint8(i + 9),
      )
    }
    offsets.set(key, tags.getUint32(i + 8, little))
  }
  if (!offsets.size) return false
  const latitude = offsets.get(2)
  const longitude = offsets.get(4)
  checkTable(offsets.size === 4 && latitude && longitude)
  checkTable(
    validCoordinate(view(await source.read(latitude, 24)), little, 90) &&
      validCoordinate(view(await source.read(longitude, 24)), little, 180),
  )
  return true
}

export async function tiffFacts(facts: Inventory, source: ImageSource, datasets: boolean) {
  const { readTiffDocument } = await import('./tiff-decode.ts')
  const doc = await readTiffDocument(source, { maxFrames: 16384 })
  checkTable(doc.directories.length <= maxEntries)
  facts.pages = doc.frameStarts.length
  const pages = new Map(
    doc.frameStarts.map((index, frame) => [doc.topLevelDirectories[index], frame]),
  )
  for (const dir of doc.directories) {
    const frame = pages.get(dir)
    const { width, height } = dir
    if (frame === undefined) facts.add({ role: 'preview', width, height })
    else
      facts.add({
        role: frame ? 'other' : 'main',
        width,
        height,
        ...(datasets ? { dataset: frame } : { frame }),
      })
    const has = (n: number) => !!dir.getTagInfo?.(n)
    if (has(34665) || has(34853)) facts.metadata.add('exif')
    if (has(34853)) {
      try {
        const gps = await dir.getTag(34853, { maxBytes: 8 })
        const at = gps?.kind === 'numbers' && gps.values[0]
        checkTable(!doc.bigTiff && at && Number.isSafeInteger(at))
        if (await tiffPosition(source, at, doc.littleEndian)) facts.metadata.add('position')
      } catch {
        facts.unchecked.add('TIFF GPS coordinates')
      }
    }
    if (has(700)) facts.metadata.add('xmp')
    if (has(33723)) facts.metadata.add('iptc')
    if (has(270)) facts.metadata.add('comment')
    if (has(34675)) {
      facts.metadata.add('icc')
      if (frame === 0) {
        const profile = await dir.getTag(34675, { maxBytes: maxMetadata })
        if (profile?.kind === 'bytes') facts.icc(profile.value, 'matching')
      }
    }
  }
}

export async function jxlFacts(facts: Inventory, source: ImageSource, limits: ImageLimits) {
  const { inspectJpegXlHeader, inspectJpegXl } = await import('./jpegxl-inspect.ts')
  const { info, header } = await inspectJpegXlHeader(source, { limits })
  facts.model = info.colorChannels === 1 ? 'gray' : 'rgb'
  if (info.previewSize) facts.add({ role: 'preview', ...info.previewSize })
  if (header.frame.iccProfile) facts.icc(header.frame.iccProfile)
  else {
    facts.converted = statesOtherColors(header.frame)
    if (info.encodedColor === 'srgb') facts.profile = 'sRGB'
  }
  if (info.animation) {
    const { ticksPerSecondNumerator: n, ticksPerSecondDenominator: d } = info.animation
    for (const frame of header.frames)
      if (!frame.isPreview && frame.duration) facts.delays.push((1000 * frame.duration * d) / n)
  }
  checkTable(info.boxes.length <= maxEntries)
  for (const box of info.boxes) {
    const end = box.offset + box.length
    const start = end - box.payloadBytes
    if (box.type === 'Exif') {
      const skip = 4 + uint32BigEndian(await source.read(start, 4), 0)
      checkTable(skip < box.payloadBytes)
      exifFacts(facts, await source.read(start + skip, box.payloadBytes - skip), start + skip)
    }
    if (box.type === 'xml ') facts.metadata.add('xmp')
    if (box.type === 'brob') facts.unchecked.add('Compressed JPEG XL metadata')
    if (box.type !== 'jhgm') continue
    const prefix = await source.read(start, 3)
    checkTable(prefix[0] === 0)
    const color = start + 3 + uint16BigEndian(prefix, 1)
    checkTable(color + 5 < end)
    const icc = color + 1 + ((await source.read(color, 1))[0] ?? 0)
    checkTable(icc + 4 < end)
    const map = icc + 4 + uint32BigEndian(await source.read(icc, 4), 0)
    checkTable(map < end)
    const { width, height } = await inspectJpegXl(
      {
        size: end - map,
        read: (at, length, options) =>
          source.read(map + at, Math.min(length, end - map - at), options),
      },
      { limits },
    )
    facts.add({ role: 'gain-map', width, height, range: [map, end] })
  }
}
