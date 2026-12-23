// Called by the image app worker. One worker holds one file or pair until the next selection.
import { inspect, type OpenView, openImage, openView, type ViewPicture } from 'purejsimage/browser'
import { layoutOf } from '../../../../src/blocks/compare/picture.ts'
import type { Area } from '../app/protocol.ts'
import { previewCopy, search } from './search.ts'

export type Address = { file: File; page?: number; frame?: number; dataset?: number }
export type Options = { align?: 'auto'; tolerance?: number; ignore?: Area[] }
export type Point = { x: number; y: number }
type Selection = { label: string; choice: Omit<Address, 'file'> }
type Request = { after: Address; before: Address; options: Options }
type Zoom = { area: Area } | { start: Point; end: Point; click: boolean }
type Call<A, G> = { ask: A; give: G; part: string }
export interface PictureCalls {
  search: Call<Parameters<typeof search>[0], Awaited<ReturnType<typeof search>>>
  previewCopy: Call<Parameters<typeof previewCopy>[0], Awaited<ReturnType<typeof previewCopy>>>
  pictures: Call<File, Awaited<ReturnType<typeof pictures>>>
  overview: Call<{ address: Address; model: string }, Awaited<ReturnType<typeof overview>>>
  detail: Call<Zoom, Awaited<ReturnType<typeof detail>>>
  changes: Call<Request, Awaited<ReturnType<typeof changes>>>
}

async function pictures(file: File) {
  const info = await inspect(file)
  if (!info.datasets.length && !info.pdf) throw new Error(info.message || 'No picture was found.')
  const choices: Selection[] = []
  const pages = info.pdf?.pageCount ?? 0
  for (const p of info.pdf?.pages.slice(0, 100) ?? [])
    choices.push({ label: `Page ${p.page}`, choice: { page: p.page } })
  const first = info.datasets[0]
  const frames = first?.frames ?? first?.axes.find((a) => a.id === 'frame')?.length ?? 1
  if (frames > 1)
    for (let frame = 0; frame < Math.min(frames, 100); frame++)
      choices.push({ label: `Frame ${frame}`, choice: { frame } })
  if (!info.pdf && frames === 1) choices.push({ label: 'Default picture', choice: {} })
  for (const layer of info.layers?.items ?? [])
    if (layer.dataset !== undefined)
      choices.push({
        label: `Layer ${layer.name} · dataset ${layer.dataset}`,
        choice: { dataset: layer.dataset },
      })
  if (info.datasetCount > 1 || info.pdf)
    for (const d of info.datasets) {
      if (info.layers?.items.some((l) => l.dataset === d.index)) continue
      choices.push({
        label: d.pdf
          ? `Figure ${d.index} · page ${d.pdf.page}`
          : `Dataset ${d.index} · ${d.id ?? d.role ?? ''}`,
        choice: { dataset: d.index },
      })
    }
  return { choices, pages, frames, datasets: info.datasetCount }
}

export const blobOf = ({ bytes, mimeType }: { bytes: Uint8Array; mimeType: string }) =>
  new Blob(
    [
      bytes.buffer instanceof ArrayBuffer
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length)
        : bytes.slice(),
    ],
    { type: mimeType },
  )

async function drawing({ file, page }: Address, signal: AbortSignal) {
  if (page === undefined) return
  const { pdf } = await inspect(file, { page, signal })
  if (!pdf || pdf.pages[0]?.scan) return
  const { openPdfPages } = await import('../../../../src/pdf-pages/index.ts')
  const { drawDetail, pageWidth } = await import('../../../../src/pdf-pages/detail.ts')
  const paper = await openPdfPages(file, { signal })
  try {
    const width = pageWidth(paper, page)
    const drawn = await paper.draw(page, { width })
    return {
      drawn,
      close: paper.close,
      width,
      zoom: (area: Area, model: string) => drawDetail(paper, page, area, { for: model }),
    }
  } catch (error) {
    paper.close()
    throw error
  }
}

let view: OpenView | undefined
let current: Awaited<ReturnType<typeof drawing>>
let currentModel = 'claude'
function photo(p: ViewPicture) {
  const { region, shows, hidden, width, height, tokens, scale } = p
  return { blob: blobOf(p), region, shows, hidden, width, height, tokens, scale }
}

async function overview(
  { address, model }: { address: Address; model: string },
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  progress('Making the overview…')
  await view?.close()
  current?.close()
  current = await drawing(address, signal)
  currentModel = model
  view = await openView(current?.drawn ?? address, { for: model, signal })
  return {
    image: photo(view.overview),
    side: view.fullSizeEdge,
    notes: view.notes,
    pageWidth: current?.width,
  }
}

async function detail(request: Zoom) {
  if (!view) throw new Error('Open a picture first.')
  const { width, height, overview, fullSizeEdge } = view
  let area: Area
  if ('area' in request) area = request.area
  else {
    const pixel = ({ x, y }: Point) =>
      overview.toFile(Math.floor(x * overview.width), Math.floor(y * overview.height))
    const a = pixel(request.start),
      b = pixel(request.end)
    const span = (a: number, b: number, length: number) => {
      const size = Math.min(length, fullSizeEdge, request.click ? 320 : Math.abs(a - b) + 1)
      return {
        start: Math.max(0, Math.min(length - size, Math.floor((a + b - size + 1) / 2))),
        size,
      }
    }
    const across = span(a.x, b.x, width),
      down = span(a.y, b.y, height)
    area = { x: across.start, y: down.start, width: across.size, height: down.size }
  }
  const closer = await current?.zoom(area, currentModel)
  const detail = closer && (await openView(closer.drawn, { for: currentModel }))
  const part = detail?.overview ?? (await view.zoom(area))
  await detail?.close()
  // Map pixel edges. fromFile returns a point near the center of an enlarged pixel.
  const first = overview.toFile(0, 0)
  const last = overview.toFile(overview.width - 1, overview.height - 1)
  const box =
    overview.position.length === 1
      ? {
          x: (first.x > last.x ? width - area.x - area.width : area.x) / width,
          y: (first.y > last.y ? height - area.y - area.height : area.y) / height,
          width: area.width / width,
          height: area.height / height,
        }
      : undefined
  return {
    image: { ...photo(part), ...(closer && { region: closer.area, scale: 1 / closer.times }) },
    box,
    draw: closer && { width: closer.grid.width * closer.times, region: closer.region },
    notes: detail?.notes,
  }
}

async function changes(
  { after, before, options }: Request,
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  progress(options.align ? 'Lining up and comparing the pictures…' : 'Comparing the pictures…')
  const a = await drawing(before, signal)
  a?.close()
  const b = await drawing(after, signal)
  b?.close()
  const comparison = openImage(b?.drawn ?? after).compare({ with: a?.drawn ?? before, ...options })
  // Ask for both results together. They share the work and can arrive at the same time.
  const [table, picture] = await Promise.all([
    comparison.table({ signal }),
    comparison.file({ signal }),
  ])
  const whole = table.row(0)
  if (whole.different === undefined)
    throw new Error('Choose pictures with colors or brightness values to compare pixels.')
  const panels = layoutOf(whole.width, whole.height, 1568)
  if (picture.width !== panels.width || picture.height !== panels.height)
    throw new Error('Cannot match the comparison to the file. Try a single plane.')
  return {
    image: blobOf(picture),
    csv: table.toCSV(),
    rows: table.rows(),
    report: table.report,
    drawing: { before: a?.width, after: b?.width },
    notes: [...(a?.drawn.notes ?? []), ...(b?.drawn.notes ?? [])].map((n) => n.kind),
    panels,
    flip: picture.changes.some((c) => c.code === 'TURNED'),
  }
}

export const pictureAnswers = { pictures, overview, detail, changes, search, previewCopy }
