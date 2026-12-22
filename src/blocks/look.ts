import { throwIfAborted } from '../abort.ts'
import { ImageError } from '../errors.ts'
import { previewIn, previewLibrary } from '../inspect/preview.ts'
import type { CropOptions } from '../pipeline.ts'
import { type CheckedStep, stepFailure } from './definitions.ts'
import { type Evaluation, evaluate, type Input } from './engine.ts'
import { sourceRectangle } from './graph.ts'
import type { Grid } from './grid.ts'
import type { Table } from './table.ts'
import {
  areaReader,
  displayChannels,
  displayRange,
  isColor,
  paint,
  tilesOf,
  whole,
} from './tiles.ts'

export interface LookOptions {
  /** Longest side of each picture in pixels, from 64 to 1024. Defaults to 320. */
  readonly panelSize?: number
}

export interface LookPanel {
  /** 0 is the opened image. Steps count from 1. */
  readonly step: number
  readonly block: string
  readonly name?: string
  readonly caption: string
  /** Where the picture sits in the PNG. */
  readonly area: Readonly<CropOptions>
}

export interface LookResult {
  readonly bytes: Uint8Array
  readonly mimeType: 'image/png'
  readonly width: number
  readonly height: number
  readonly panels: readonly LookPanel[]
}

// The library ships no font. Seven base-32 digits hold the rows of one 5 by 7 letter.
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,:-+/_? '
const shapes =
  'ehhvhhhuhhuhhuehgggheuhhhhhuvgguggvvggugggehgnhhfhhhvhhhe44444e72222ichikokihggggggvhrllhhh' +
  'hpljhhhehhhhheuhhugggehhhliduhhukihfgge11uv444444hhhhhhehhhhha4hhhllrhhha4ahhhha4444v1248gv' +
  'ehjlphe4c4444eeh168gvu11e11u26aiv22vgu11he68guhhev124888ehhehheehhf12c00000cc0000c480cc0cc0' +
  '000v000044v44011248gg000000veh124040000000'

class Canvas {
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.data = new Uint8Array(width * height * 3).fill(24)
  }

  fill(area: CropOptions, red: number, green: number, blue: number) {
    const right = Math.min(this.width, area.x + area.width)
    const bottom = Math.min(this.height, area.y + area.height)
    for (let y = Math.max(0, area.y); y < bottom; y++)
      for (let x = Math.max(0, area.x); x < right; x++) {
        const at = (y * this.width + x) * 3
        this.data[at] = red
        this.data[at + 1] = green
        this.data[at + 2] = blue
      }
  }

  /** Write one line. Long text gets the small letters first and is cut only if it still overflows. */
  text(value: string, x: number, y: number, size: number, room: number) {
    const scale = value.length * 6 * size <= room ? size : 1
    const fits = Math.floor(room / (6 * scale))
    const shown = value.length > fits ? `${value.slice(0, fits - 2)}..` : value
    for (const [index, letter] of [...shown.toUpperCase()].entries()) {
      const at = letters.indexOf(letters.includes(letter) ? letter : '?') * 7
      for (let row = 0; row < 7; row++) {
        const bits = Number.parseInt(shapes[at + row] ?? '0', 32)
        for (let column = 0; column < 5; column++)
          if (bits & (16 >> column))
            this.fill(
              {
                x: x + (index * 6 + column) * scale,
                y: y + row * scale,
                width: scale,
                height: scale,
              },
              240,
              240,
              240,
            )
      }
    }
  }

  /** Copy a picture and repeat its pixels `zoom` times. */
  picture({ data, width, height }: Picture, x: number, y: number, zoom: number) {
    for (let row = 0; row < height * zoom; row++) {
      const from = Math.floor(row / zoom) * width * 3
      let to = ((y + row) * this.width + x) * 3
      for (let column = 0; column < width; column++)
        for (let repeat = 0; repeat < zoom; repeat++, to += 3) {
          this.data[to] = data[from + column * 3] ?? 0
          this.data[to + 1] = data[from + column * 3 + 1] ?? 0
          this.data[to + 2] = data[from + column * 3 + 2] ?? 0
        }
    }
  }
}

interface Picture {
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
}

interface Layout {
  /** The part of the plane that every picture shows, in pixels of the selected level. */
  readonly area: CropOptions
  readonly width: number
  readonly height: number
  /** Picture column and row under each pixel of the area. */
  readonly columns: Uint16Array
  readonly rows: Uint16Array
}

function layoutOf({ x, y, width, height }: Grid, size: number, flipY: boolean): Layout {
  const scale = Math.min(1, size / Math.max(width, height))
  const across = Math.max(1, Math.round(width * scale))
  const down = Math.max(1, Math.round(height * scale))
  return {
    area: { x, y, width, height },
    width: across,
    height: down,
    columns: Uint16Array.from({ length: width }, (_, i) => Math.floor((i * across) / width)),
    rows: Uint16Array.from({ length: height }, (_, i) => {
      const row = Math.floor((i * down) / height)
      return flipY ? down - 1 - row : row
    }),
  }
}

/** One picture that is filled while the tiles pass by. */
interface Painter {
  add(tile: CropOptions, signal: AbortSignal | undefined): Promise<void>
  finish(): Picture
}

/** Average every source pixel, so that nothing small disappears by chance. */
async function averaged(grid: Grid, layout: Layout, signal?: AbortSignal): Promise<Painter> {
  const { area, width, height, columns, rows } = layout
  const read = areaReader(grid)
  const left = area.x - grid.x
  const top = area.y - grid.y
  const ranges = await displayRange(grid, { ...area, x: left, y: top }, signal, read)
  const channels = displayChannels(grid)
  const sums = new Float64Array(width * height * channels)
  const counts = new Float64Array(width * height)
  return {
    async add(part, signal) {
      const tile = await read({ ...part, x: part.x + left, y: part.y + top }, signal)
      const bytes = new Uint8Array(part.width * part.height * channels)
      try {
        paint(grid, tile, ranges, bytes, 0, part.width * channels)
      } finally {
        tile.release()
      }
      let from = 0
      for (let y = 0; y < part.height; y++) {
        const row = (rows[part.y + y] ?? 0) * width
        for (let x = 0; x < part.width; x++) {
          const to = row + (columns[part.x + x] ?? 0)
          counts[to] = (counts[to] ?? 0) + 1
          for (let c = to * channels; c < (to + 1) * channels; c++)
            sums[c] = (sums[c] ?? 0) + (bytes[from++] ?? 0)
        }
      }
    },
    finish() {
      const data = new Uint8Array(width * height * 3)
      for (let i = 0; i < counts.length; i++) {
        const count = counts[i] || 1
        // Show transparency on white, as the JPEG output does.
        const alpha = channels === 4 ? (sums[i * 4 + 3] ?? 0) / count / 255 : 1
        for (let c = 0; c < 3; c++) {
          const value = (sums[i * channels + (channels === 1 ? 0 : c)] ?? 0) / count
          data[i * 3 + c] = Math.round(value * alpha + 255 * (1 - alpha))
        }
      }
      return { data, width, height }
    },
  }
}

/** Give each object its own color. A picture pixel shows any object that touches it. */
function labelled(labels: Grid, { width, height, columns, rows }: Layout): Painter {
  const read = areaReader(labels)
  const data = new Uint8Array(width * height * 3)
  return {
    async add(part, signal) {
      const tile = await read(part, signal)
      try {
        for (let y = 0; y < part.height; y++) {
          const row = (rows[part.y + y] ?? 0) * width
          for (let x = 0; x < part.width; x++) {
            const label = Number(tile.data[y * tile.rowStrideElements + x])
            if (label === 0) continue
            const to = (row + (columns[part.x + x] ?? 0)) * 3
            // Steps of the golden ratio keep the colors of nearby numbers apart.
            const turn = 2 * Math.PI * ((label * 0.618034) % 1)
            for (let c = 0; c < 3; c++)
              data[to + c] = 150 + 105 * Math.cos(turn - (c * 2 * Math.PI) / 3)
          }
        }
      } finally {
        tile.release()
      }
    },
    finish: () => ({ data, width, height }),
  }
}

/** Show the whole opened image with the kept rectangle, using a small level where one exists. */
async function overview(evaluation: Evaluation, kept: Grid, width: number, height: number) {
  const { session, platform, signal, source, flipY } = evaluation
  const { region: _region, level: _level, ...select } = evaluation.select
  try {
    const { bytes } = await previewIn(session, { ...select, width, height }, platform)
    const library = await previewLibrary(platform, 'png')
    const image = await library.open(bytes)
    const raw = await image
      .flatten({ background: '#ffffff' })
      .convertPixelFormat({ format: 'rgb8' })
      .toRaw(signal ? { signal } : {})
    if (!(raw.data instanceof Uint8Array)) return
    const canvas = new Canvas(raw.width, raw.height)
    canvas.data.set(raw.data)
    const box = sourceRectangle(kept, whole(kept))
    const across = canvas.width / (source.width * source.scaleX)
    const down = canvas.height / (source.height * source.scaleY)
    const x = Math.min(canvas.width - 4, Math.floor(box.x * across))
    const top = flipY ? source.height * source.scaleY - box.y - box.height : box.y
    const y = Math.min(canvas.height - 4, Math.floor(top * down))
    const w = Math.max(4, Math.min(canvas.width - x, Math.ceil(box.width * across)))
    const h = Math.max(4, Math.min(canvas.height - y, Math.ceil(box.height * down)))
    for (const edge of [
      { x, y, width: w, height: 1 },
      { x, y: y + h - 1, width: w, height: 1 },
      { x, y, width: 1, height: h },
      { x: x + w - 1, y, width: 1, height: h },
    ])
      canvas.fill(edge, 0, 255, 0)
    return canvas
  } catch (error) {
    throwIfAborted(signal)
    // Some native components have no display colors. Show the kept part like any other step.
    if (error instanceof ImageError) return
    throw error
  }
}

const words = (name: string) => name.replace(/[A-Z]/gu, (letter) => ` ${letter.toLowerCase()}`)
const short = (value: number) => String(Number(value.toPrecision(6)))

function describe({ block, values }: CheckedStep, used?: string, table?: Table) {
  if (block === 'region') return `${values.width} x ${values.height} at ${values.x}, ${values.y}`
  const settings = Object.entries(values)
    .filter(([key]) => key !== 'component')
    .map(([key, value]) => `${key} ${String(value)}`)
  const parts = block === 'objects' ? [`${table?.rowCount ?? 0} found`] : settings
  return [...parts, ...(used ? [used] : [])].join(', ')
}

/** Pictures without colors show one value per pixel. Name it when there are more. */
function openedAs(grid: Grid, flipY: boolean) {
  const { components } = grid.dataset.descriptor
  const full = `${Math.round(grid.width * grid.scaleX)} x ${Math.round(grid.height * grid.scaleY)}`
  const size = flipY ? `${full}, row 0 at the bottom` : full
  const first = components[0]?.id
  return components.length === 1 || isColor(grid) ? size : `${size}, component 0: ${first}`
}

/** Draw every step over the same area. All pictures are made in one pass over the image. */
export function look(
  input: Input,
  steps: readonly CheckedStep[],
  size: number,
  signal?: AbortSignal,
): Promise<LookResult> {
  return evaluate(
    input,
    steps,
    signal,
    async (evaluation) => {
      try {
        return await draw(evaluation, steps, size)
      } catch (error) {
        throwIfAborted(evaluation.signal)
        throw stepFailure(steps.length, steps.at(-1)?.block ?? 'open', error)
      }
    },
    size,
  )
}

async function draw(
  evaluation: Evaluation,
  steps: readonly CheckedStep[],
  size: number,
): Promise<LookResult> {
  const { budget, opened, source, platform, signal, tileSize, values, flipY } = evaluation
  const grids = values.map((value) => (value.kind === 'objects' ? value.found.grid : value.grid))
  const last = grids.at(-1) ?? opened
  const layout = layoutOf(last, size, flipY)

  const count = steps.length + 1
  const across = Math.ceil(Math.sqrt(count))
  const scale = size < 240 ? 1 : 2
  const gap = 8
  const header = 20 * scale
  const zoom = Math.max(1, Math.floor(size / Math.max(layout.width, layout.height)))
  const pictureHeight = Math.max(layout.height * zoom, Math.ceil(size / 2))
  const cell = { width: size + gap, height: pictureHeight + header + gap }
  const width = across * cell.width + gap
  const height = Math.ceil(count / across) * cell.height + gap
  budget.reserve(3 * width * height + count * layout.width * layout.height * 5 * 8)
  const canvas = new Canvas(width, height)

  const tables: (Table | undefined)[] = []
  const painters: (Painter | undefined)[] = []
  const cropped = last.width !== source.width || last.height !== source.height
  const first = cropped ? await overview(evaluation, last, size, pictureHeight) : undefined
  painters.push(first ? undefined : await averaged(opened, layout, signal))
  for (const [index, value] of values.entries()) {
    if (value.kind === 'image') {
      painters.push(await averaged(value.grid, layout, signal))
      continue
    }
    const { table, labels } = await evaluation.measure(index)
    tables[index] = table
    painters.push(labels && labelled(labels, layout))
  }
  for (const part of tilesOf({ ...whole(last) }, tileSize)) {
    throwIfAborted(signal)
    for (const painter of painters) await painter?.add(part, signal)
  }

  const panels = Array.from({ length: count }, (_, index): LookPanel => {
    const step = steps[index - 1]
    const table = tables[index - 1]
    const block = step?.block ?? 'open'
    const name = step?.name
    const title = `${index} ${block}${name ? ` as ${name}` : ''}`
    const detail = step ? describe(step, values[index - 1]?.used, table) : openedAs(opened, flipY)
    const x = gap + (index % across) * cell.width
    const y = gap + Math.floor(index / across) * cell.height
    canvas.text(title, x, y, scale, size)
    canvas.text(detail, x, y + 9 * scale, scale, size)
    const top = y + header
    const caption = detail ? `${title}: ${detail}` : title
    const base = { step: index, block, ...(name ? { name } : {}), caption }
    if (block === 'statistics' && table) {
      const lines = table.columns
        .slice(4)
        .map(({ name, values, unit }) => `${words(name)} ${short(values[0] ?? 0)} ${unit ?? ''}`)
      for (const [row, line] of lines.entries())
        canvas.text(line, x, top + row * 10 * scale, scale, size)
      return { ...base, area: { x, y: top, width: size, height: pictureHeight } }
    }
    const picture = index === 0 && first ? first : painters[index]?.finish()
    if (!picture) return { ...base, area: { x, y: top, width: 0, height: 0 } }
    const repeat = picture === first ? 1 : zoom
    canvas.picture(picture, x, top, repeat)
    const shown = { width: picture.width * repeat, height: picture.height * repeat }
    return { ...base, area: { x, y: top, ...shown } }
  })
  const library = await previewLibrary(platform, 'png')
  const image = library.fromRaw(canvas.data, {
    width,
    height,
    format: 'rgb8',
    ownership: 'borrow',
  })
  const bytes = await image.png().toBuffer(signal ? { signal } : {})
  return { bytes, mimeType: 'image/png', width, height, panels }
}
