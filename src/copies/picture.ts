import { throwIfAborted } from '../abort.ts'
import { sourceFacts } from '../codec.ts'
import { nextTurn } from '../engine/turn.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { fingerprint } from '../fingerprint.ts'
import { checkHost } from '../host-globals.ts'
import { displayPicture } from '../inspect/display-picture.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { photoGeometry } from '../inspect/geometry.ts'
import { type Session, withInput } from '../inspect/inspect.ts'
import { pictureAt } from '../inspect/pictures.ts'
import { previewImage } from '../inspect/preview.ts'
import { type SelectionOptions, selectedDataset, selectPlane } from '../inspect/selection.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import { type Gray, normalize, reduce } from '../locate/features.ts'
import { label } from '../picture-label.ts'
import { readPixels } from '../pipeline.ts'
import { orderedPixelBlocks, pixelStorage } from '../pixel.ts'
import { rasterSampleBytes } from '../raster.ts'
import { copyNativePlane } from '../scientific/native-plane.ts'
import { searchView } from '../search-view.ts'
import type { ImageSource } from '../source.ts'
import { IncrementalSha256 } from '../source-identity.ts'
import { patchRow } from './detail.ts'
import { metadata } from './metadata.ts'
import { scanView } from './pack.ts'
import type { Address, Entry } from './types.ts'

const usualEdge = 512
export function hash(gray: Gray) {
  const small = reduce(gray, 32)
  const data = new Uint8Array(4096)
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      const at = (y * 32 + x) * 4
      const v =
        small.data[
          Math.floor((y * small.height) / 32) * small.width + Math.floor((x * small.width) / 32)
        ] ?? 0
      data[at] = data[at + 1] = data[at + 2] = v
      data[at + 3] = 255
    }
  return fingerprint(data)
}

/** Brightness from 0 to 255 of a row over white paper. */
function grayBytes(data: Uint8Array, channels: number, line: Float64Array) {
  if (channels === 1) line.set(data)
  else
    for (let x = 0, p = 0; x < line.length; x++, p += channels)
      line[x] = (77 * (data[p] ?? 0) + 150 * (data[p + 1] ?? 0) + 29 * (data[p + 2] ?? 0)) / 256
  if (channels === 4)
    for (let x = 0, p = 3; x < line.length; x++, p += 4)
      line[x] = 255 + (((line[x] ?? 0) - 255) * (data[p] ?? 0)) / 255
}
function graySamples(data: Uint8Array, channels: number, bytes: number, line: Float64Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  const sample = (p: number) => (bytes === 2 ? view.getUint16(p) / 257 : view.getFloat32(p) * 255)
  for (let x = 0, p = 0; x < line.length; x++, p += channels * bytes) {
    const v =
      channels === 1
        ? sample(p)
        : (77 * sample(p) + 150 * sample(p + bytes) + 29 * sample(p + 2 * bytes)) / 256
    line[x] = channels === 4 ? 255 + ((v - 255) * sample(p + 3 * bytes)) / 255 : v
  }
}

function grayBoxes(width: number, height: number, edge: number) {
  const scale = Math.min(1, edge / Math.max(width, height))
  const w = Math.max(1, Math.round(width * scale)),
    h = Math.max(1, Math.round(height * scale))
  const sums = new Float32Array(w * h)
  if (width > 8_388_608) throw invalidInput('Choose a picture with rows up to 8388608 pixels wide.')
  const columns = Uint16Array.from({ length: width }, (_, x) => Math.floor(((x + 0.5) * w) / width))
  const across = new Uint32Array(w),
    down = new Uint32Array(h)
  for (const column of columns) across[column] = (across[column] ?? 0) + 1
  const line = new Float64Array(width)

  return {
    line,
    add(y: number) {
      const top = Math.floor(((y + 0.5) * h) / height),
        row = top * w
      down[top] = (down[top] ?? 0) + 1
      for (let x = 0; x < width; x++) {
        const i = row + (columns[x] ?? 0)
        sums[i] = (sums[i] ?? 0) + (line[x] ?? 0)
      }
    },
    finish() {
      for (let y = 0, i = 0; y < h; y++)
        for (let x = 0; x < w; x++, i++)
          sums[i] = (sums[i] ?? 0) / ((across[x] ?? 0) * (down[y] ?? 0))
      return { width: w, height: h, data: normalize(sums) }
    },
  }
}

/**
 * `true` reads a picture again for a comparison, without the digest of its pixels. `detail` never
 * uses a reduced JPEG. A number is the longest side of the gray view, for a closer look.
 */
export type Reading = boolean | 'detail' | number

// Sum each box while the decoder still owns its rows. Hash all channels,
// including hidden colors under transparency, before making a gray view.
async function photograph(
  session: Session,
  platform: FormatPlatform,
  options: SelectionOptions,
  verify: Reading = false,
) {
  if (session.opened.kind !== 'image') throw invalidInput('Choose a photo.')
  const photo = pictureAt(session.opened, options.dataset)
  const size = photoGeometry(photo.metadata)
  const reduced =
    verify !== 'detail' &&
    !!photo.codec[sourceFacts]?.decodesEighth &&
    size.width * size.height > 4000000
  const edge = typeof verify === 'number' ? verify : usualEdge
  const { image, selection } = await previewImage(
    session,
    options,
    platform,
    reduced
      ? { width: edge, height: edge }
      : { width: Math.max(size.width, size.height), height: Math.max(size.width, size.height) },
  )
  const digest = platform.sha256?.() ?? new IncrementalSha256()
  let type = ''
  let gray: (Gray & { detail?: Uint8Array }) | undefined
  const comparing = { ...options, compare: true }
  await image[readPixels](comparing, async (blocks, width, height, format) => {
    const boxes = grayBoxes(width, height, edge)
    const { line } = boxes
    const detail = !reduced && width >= 192 && height >= 192 ? new Uint8Array(64 * 576) : undefined
    const { channels, bytesPerSample } = pixelStorage(format)
    const size = channels * bytesPerSample
    type = `${(format.includes('f') ? 'float' : 'uint') + String(bytesPerSample * 8)}/${channels}`
    for await (const block of orderedPixelBlocks(blocks, width, height, format, options.signal)) {
      try {
        for (let y = 0; y < block.height; y++) {
          const start = y * block.stride
          const bytes = block.data.subarray(start, start + width * size)
          if (!reduced && !verify) digest.update(bytes)
          if (bytesPerSample === 1) grayBytes(bytes, channels, line)
          else graySamples(bytes, channels, bytesPerSample, line)
          boxes.add(block.y + y)
          const patch = detail ? patchRow(block.y + y, height) : -1
          if (patch >= 0 && detail)
            for (let band = 0; band < 8; band++) {
              const left = Math.floor(((band + 0.5) * width) / 8) - 12
              for (let dx = 0; dx < 24; dx++)
                if (Math.floor(((left + dx) * 8) / width) === band)
                  detail[patch + band * 576 + dx] = Math.max(0, Math.min(255, line[left + dx] ?? 0))
            }
        }
      } finally {
        block.release?.()
      }
    }
    gray = { ...boxes.finish(), ...(detail ? { detail } : {}) }
  })
  if (!gray) throw invalidInput('The decoder returned no pixels.')
  const { width, height } = selection?.region ?? size
  return {
    width,
    height,
    gray,
    reduced,
    note: image.damage?.message ?? '',
    pixels: reduced || verify ? '' : `${type}/${digest.digest()}`,
  }
}

// A reduced scan already has one RGB sample per cell. Average brightness
// directly into the search view, without a second color image or an alpha plane.
async function scanGray(session: Session, selection: SelectionOptions, edge: number) {
  const options = { ...selection, [searchView]: true }
  const dataset = await selectedDataset(session, options)
  const { request } = selectPlane(session, dataset, options, { width: edge, height: edge })
  const { width, height } = request
  if (width * height > 1_048_576 || !request.resolutionLevel) return
  const data = new Uint8Array(width * height)
  let at = 0
  for await (const block of dataset.readPlane(request)) {
    try {
      if (block.width !== width || block.format.channels !== 3 || block.y * width !== at)
        throw invalidInput('Incomplete PDF page. Check the file with inspect.')
      const rgb = block.data
      for (let y = 0; y < block.height; y++) {
        for (let p = y * block.stride, end = p + width * 3; p < end; p += 3)
          data[at++] =
            (77 * (rgb[p] ?? 0) + 150 * (rgb[p + 1] ?? 0) + 29 * (rgb[p + 2] ?? 0) + 128) >> 8
      }
    } finally {
      block.release?.()
    }
  }
  if (at !== data.length) throw invalidInput('Incomplete PDF page. Check the file with inspect.')
  const gray = reduce({ width, height, data }, edge)
  // Most scans already cover the full range. Only stretch the others.
  let low = 255,
    high = 0
  const values = gray.data
  for (let i = 0; i < values.length && (low || high < 255); i++) {
    low = Math.min(low, values[i] ?? 0)
    high = Math.max(high, values[i] ?? 0)
  }
  if (low === high) values.fill(0)
  else if (low || high < 255) {
    const table = new Uint8Array(256)
    for (let i = low; i <= high; i++) table[i] = Math.round(((i - low) * 255) / (high - low))
    for (let i = 0; i < values.length; i++) values[i] = table[values[i] ?? 0] ?? 0
  }
  scanView(gray)
  return gray
}

async function plane(
  session: Session,
  platform: FormatPlatform,
  options: SelectionOptions,
  verify: Reading = false,
) {
  const edge = typeof verify === 'number' ? verify : usualEdge
  const dataset = await selectedDataset(session, options)
  const { sampleType, components, axes, capabilities } = dataset.descriptor
  const numpy = session.inspection.reader?.id === 'purejsimage/npy'
  const last = axes.find((a) => a.id === 'axis2')?.length
  const packed =
    !options.at && !options.axes && numpy && axes.length === 3 && last && last <= 4 ? last : 0
  const selection: SelectionOptions =
    numpy && !options.axes && !options.at && (axes.length === 2 || packed)
      ? { ...options, axes: ['axis1', 'axis0'], ...(packed ? { at: { axis2: 0 } } : {}) }
      : options
  const { request } = selectPlane(session, dataset, selection)
  const { width, height } = request
  const multi =
    !packed &&
    !options.at &&
    options.channel === undefined &&
    axes.some(
      (axis) =>
        !request.displayAxes.includes(axis.id) &&
        axis.length > 1 &&
        !(
          options.frame !== undefined &&
          (axis.id === 'frame' || axis.id === 'page' || axis.kind === 'time')
        ),
    )
  const channels = packed || components.length
  // A page or a large figure with smaller copies is not decoded at full size, as a large JPEG is not.
  const reduced =
    capabilities.resolutionLevels &&
    width * height > (options.page === undefined ? 4_000_000 : 1_000_000)
  const size = rasterSampleBytes(sampleType)
  const row = width * channels * size
  const budget = 64 * 1024 * 1024
  let pixels = ''
  // Rows arrive in canonical big-endian order, independent of file storage.
  // A NumPy export has shape [height,width,components]. Keep every component.
  if (
    typeof verify !== 'number' &&
    !reduced &&
    !multi &&
    options.component === undefined &&
    row <= budget &&
    row * height <= session.inspection.limits.maxExecutionBytes &&
    (capabilities.regionReads || height * (row + 4) <= budget)
  ) {
    const band = capabilities.regionReads
      ? Math.min(height, Math.max(1, Math.floor(4194304 / (row + 4))))
      : height
    const bytes = new Uint8Array(band * row)
    // A PDF figure already passes through here in bands. Make the
    // same boxes as for a photo while all the samples are in hand.
    const boxes =
      session.opened.kind === 'native' &&
      session.opened.pdf &&
      !capabilities.resolutionLevels &&
      typeof verify === 'boolean'
        ? grayBoxes(width, height, edge)
        : undefined
    const component = new Uint8Array(packed ? band * width * size : 0)
    const digest = platform.sha256?.() ?? new IncrementalSha256()
    for (let y = 0; y < height; y += band) {
      const lines = Math.min(band, height - y)
      const region = { x: 0, y, width, height: lines }
      if (packed) {
        for (let c = 0; c < packed; c++) {
          const plane = selectPlane(session, dataset, { ...selection, region, at: { axis2: c } })
          await copyNativePlane(dataset, plane.request, component, width)
          for (let i = 0, k = c * size; i < lines * width * size; k += channels * size)
            for (let b = 0; b < size; b++) bytes[k + b] = component[i++] ?? 0
        }
      } else {
        const plane = selectPlane(session, dataset, { ...selection, region })
        await copyNativePlane(dataset, plane.request, bytes, width)
      }
      digest.update(bytes.subarray(0, lines * row))
      if (boxes)
        for (let j = 0; j < lines; j++) {
          grayBytes(bytes.subarray(j * row, (j + 1) * row), channels, boxes.line)
          boxes.add(y + j)
        }
    }
    pixels = `${sampleType}/${channels}/${digest.digest()}`
    if (boxes) return { width, height, pixels, gray: boxes.finish(), multi, reduced, note: '' }
  }
  try {
    const scan =
      reduced &&
      typeof verify === 'boolean' &&
      session.opened.kind === 'native' &&
      session.opened.pdf
    if (scan && options.page !== undefined && options.component === undefined) {
      const gray = await scanGray(session, selection, edge)
      if (gray) return { width, height, pixels, gray, multi, reduced, note: '' }
    }
    const view = scan ? { ...selection, [searchView]: true } : selection
    const { image } = await previewImage(session, view, platform, {
      width: edge,
      height: edge,
    })
    const { result: raw } = await image[readPixels]({
      format: 'rgba8',
      ...options,
      compare: true,
    })
    if (!raw) throw invalidInput('Expected pixels to compare')
    const values = new Float32Array(raw.width * raw.height)
    const d = raw.data
    for (let i = 0, p = 0; i < values.length; i++, p += 4) {
      const v = (77 * (d[p] ?? 0) + 150 * (d[p + 1] ?? 0) + 29 * (d[p + 2] ?? 0)) / 256
      values[i] = 255 + ((v - 255) * (d[p + 3] ?? 0)) / 255
    }
    const gray = { width: raw.width, height: raw.height, data: normalize(values) }
    if (scan) scanView(gray)
    return {
      width,
      height,
      pixels,
      gray,
      multi,
      reduced,
      note: packed
        ? 'Interpreted the last array axis as components. The preview shows component zero.'
        : '',
    }
  } catch (error) {
    checkHost(error)
    if (!pixels || !(error instanceof ImageError) || options.signal?.aborted) throw error
    return {
      width,
      height,
      pixels,
      gray: { width: 1, height: 1, data: new Uint8Array(1) },
      multi,
      note: 'Only exact samples were compared. This plane has no display preview.',
    }
  }
}

function* selections({ inspection, opened }: Session): Generator<Omit<Address, 'file'>> {
  if (opened.kind === 'native' && opened.pdf) {
    for (const page of opened.pdf.report.pages) {
      if (page.scan) yield { page: page.page }
      // The page stands for the scan that fills it, and for the layers of one.
      for (let i = page.firstDataset; i < page.firstDataset + page.count; i++)
        if (!opened.pdf.fillsPage(i)) yield { dataset: i }
    }
  } else if (opened.kind === 'image' && opened.metadata.pictures) {
    for (let dataset = 0; dataset < opened.metadata.pictures.count; dataset++) yield { dataset }
  } else if (
    inspection.reader?.id === 'purejsimage/tiff' ||
    (opened.kind === 'image' && opened.codec[sourceFacts]?.frameGeometry)
  ) {
    if (inspection.datasetCount > 1) {
      for (let dataset = 0; dataset < inspection.datasetCount; dataset++) yield { dataset }
    } else {
      const frames =
        opened.kind === 'image' ? opened.metadata.frames : inspection.datasets[0]?.frames
      if (frames && frames > 1) for (let frame = 0; frame < frames; frame++) yield { frame }
      else yield {}
    }
  } else yield {}
}

/** The search keeps this with the files it could not read, and reports it apart from them. */
export const noPictures = 'This PDF has no pictures. Text and drawings are not searched.'

/** The pictures of a PDF page have consecutive numbers. */
interface PageRange {
  readonly page: number
  readonly firstDataset: number
  readonly count: number
}

function pageOf(pages: readonly PageRange[], { page, dataset }: Omit<Address, 'file'>) {
  if (dataset === undefined) return page
  return pages.find((p) => dataset >= p.firstDataset && dataset < p.firstDataset + p.count)?.page
}

type Described = Pick<Entry, 'facts' | 'gray' | 'pixels' | 'hash'>
/** Take each picture as soon as it is read, instead of all at the end. */
export interface Stream {
  /** Pictures that an earlier run has read. */
  skip: number
  take(picture: Described, read: number): Promise<void>
  /** The limit was reached and the file has more. */
  more(): void
}

export async function describe(
  source: ImageSource,
  file: string,
  options: InspectionOptions,
  platform: FormatPlatform,
  limit: number,
  skipped: { name: string; message: string }[],
  only?: Address | Address[],
  verify: Reading = false,
  stream?: Stream,
) {
  return withInput(
    source,
    options,
    async (original) => {
      const { meter } = original
      let extra: ReturnType<typeof metadata> | undefined
      const results: Described[] = []
      let taken = stream?.skip ?? 0
      // A logo can be on each page of a PDF. Read such a picture once.
      const repeated = new Map<number, Awaited<ReturnType<typeof plane | typeof photograph>>>()
      const abort = options.signal ? { signal: options.signal } : {}
      let count = 0
      for (const choice of only ? (Array.isArray(only) ? only : [only]) : selections(original)) {
        if (count++ >= limit) {
          stream?.more()
          break
        }
        if (count <= (stream?.skip ?? 0)) continue
        await nextTurn()
        throwIfAborted(options.signal)
        const picture = { file, ...choice }
        const name = label(picture)
        const pdf = original.opened.kind === 'native' ? original.opened.pdf : undefined
        const page = pdf && pageOf(pdf.report.pages, choice)
        const region = pdf?.pictures[choice.dataset ?? -1]?.region
        let picked: Described
        try {
          const { inspection, opened } = original

          const display = await displayPicture(original, { ...abort, ...choice })
          const session = display ? { ...original, opened: display } : original
          const format =
            session.opened.kind === 'image'
              ? session.opened.codec.format
              : (inspection.format ?? 'unknown')
          const times = opened.kind === 'image' ? opened.metadata.timestamps : undefined
          const exifDate = times?.original ?? times?.digitized ?? times?.modified
          extra ??=
            session.opened.kind === 'image' && session.opened.codec[sourceFacts]?.cameraMetadata
              ? metadata(await source.read(0, Math.min(source.size, 262144), abort))
              : {}

          const selection = { ...abort, ...choice }
          const native = session.opened.kind === 'native' || session.opened.native
          const first =
            opened.kind === 'native' && choice.dataset !== undefined
              ? opened.pdf?.firstOf(choice.dataset)
              : undefined
          const known = first === undefined ? undefined : repeated.get(first)
          const result =
            known ??
            (native
              ? await plane(session, platform, selection, verify)
              : await photograph(session, platform, selection, verify))
          if (first !== undefined && !known) {
            const [oldest] = repeated.keys()
            if (repeated.size >= 16 && oldest !== undefined) repeated.delete(oldest)
            repeated.set(first, result)
          }
          const { width, height, gray } = result
          const many =
            ('multi' in result && result.multi) ||
            (name === file &&
              !display &&
              (inspection.datasetCount > 1 || (inspection.datasets[0]?.frames ?? 1) > 1))
          const pixels = many ? '' : result.pixels
          const reduced = 'reduced' in result && result.reduced
          const note =
            result.note ||
            (many
              ? 'Only the default plane was read. Compare the other planes separately.'
              : !pixels && !reduced
                ? 'Only a preview fits. Extract a smaller plane to compare exact samples.'
                : '')
          const facts = {
            name,
            picture,
            ...(page ? { page } : {}),
            ...(region && { region }),
            width,
            height,
            byteLength: source.size,
            format,
            ...extra,
            ...(times?.original ? { originalDate: times.original } : {}),
            ...(exifDate ? { exifDate } : {}),
            ...(reduced ? { reduced: true } : {}),
            ...(note ? { note } : {}),
          }
          picked = { facts, gray, pixels, hash: hash(gray) }
        } catch (error) {
          throwIfAborted(options.signal)
          checkHost(error)
          if (only || file === name) throw error
          if (error instanceof ImageError && error.code === 'LIMIT_EXCEEDED') meter.beginExecution()
          skipped.push({
            name,
            message: `${page ? `On page ${page}. ` : ''}${error instanceof Error ? error.message : 'Check its format.'}`,
          })
          continue
        }
        // Report a read that failed. Then give the next picture the full read budget.
        meter.snapshot()
        meter.beginExecution()
        if (stream) {
          taken++
          await stream.take(picked, count)
        } else results.push(picked)
      }
      if (!count) throw invalidInput(noPictures)
      if (!results.length && !taken)
        throw invalidInput('No pictures could be read. Check the file with inspect.')
      return results
    },
    await platform.formats.discover(),
  )
}
