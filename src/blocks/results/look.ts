import { pngCodec } from '../../codec-entries/png.ts'
import type { Area, EngineValue } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import { createImageLibraryForPlatform } from '../../image-core.ts'
import type { PreviewPlatform } from '../../inspect/preview.ts'
import type { CropOptions } from '../../pipeline.ts'
import type { ProgramStep } from '../check.ts'
import { savedProgram } from '../connect.ts'
import { isObject } from '../other.ts'
import { regionArea } from '../region/kernel.ts'
import { settingsOf } from '../report.ts'
import { rangeOf } from '../shared/histogram.ts'
import { painter, shownChannels } from '../shared/paint.ts'
import { count, short } from '../shared/words.ts'
import {
  type Context,
  cut,
  given,
  ownValue,
  type Step,
  sourceArea,
  stepPoint,
  wholeArea,
} from '../step.ts'
import { Table } from '../table.ts'
import { Canvas, type Colors } from './canvas.ts'
import { type LookPanel, largestSide } from './look-options.ts'

export interface LookRequest {
  readonly panelSize?: number
  /** Only the last step, one image pixel for each picture pixel. */
  readonly single?: boolean
  readonly region?: Readonly<CropOptions>
  /** The places of a comparison in place of the steps. */
  readonly sheet?: boolean
}

export interface LookPicture {
  readonly bytes: Uint8Array
  readonly mimeType: 'image/png'
  readonly width: number
  readonly height: number
  readonly panels: readonly LookPanel[]
}

/** The steps of a program and what they give. */
export interface Followed {
  /** What was opened, and then what each step gives. */
  readonly trail: readonly Step[]
  readonly steps: readonly ProgramStep[]
  /** All of the input, when only a part of it was opened or kept. */
  overview(side: number): Promise<Step | undefined>
}

const mostNumbers = 60
const gap = 8

/** The part of a step that shows an area of the source, as far as it has pixels there. */
function partOf(context: Context, step: Step, area: Area): Step {
  const cover = sourceArea(step.layout, wholeArea(step.image))
  const x = Math.max(area.x, cover.x)
  const y = Math.max(area.y, cover.y)
  const width = Math.min(area.x + area.width, cover.x + cover.width) - x
  const height = Math.min(area.y + area.height, cover.y + cover.height) - y
  if (width <= 0 || height <= 0) return step
  const part = regionArea(step, { x, y, width, height })
  const key = `${step.image.key}/shown ${part.x} ${part.y} ${part.width} ${part.height}`
  return cut(context, step, key, part)
}

class Shown implements Colors {
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
  constructor(data: Uint8Array, width: number, height: number) {
    this.data = data
    this.width = width
    this.height = height
  }
}

const sizeWithin = ({ width, height }: Pick<Area, 'width' | 'height'>, side: number) => {
  const scale = Math.min(1, side / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

/** A small picture. It averages every pixel, so that nothing small disappears by chance. */
function shrunk(context: Context, step: Step, side: number): EngineValue<Shown> {
  const { image, southFirst } = step
  const { width, height } = sizeWithin(image, side)
  const channels = shownChannels(step)
  const objects = image.kind === 'labels'
  /** The first column that each picture pixel covers, and the end of the last one. */
  const starts = Uint32Array.from({ length: width + 1 }, (_, i) =>
    Math.ceil((i * image.width) / width),
  )
  const rows = Uint16Array.from({ length: image.height }, (_, i) => {
    const row = Math.floor((i * height) / image.height)
    // A map is shown with north at the top.
    return southFirst ? height - 1 - row : row
  })
  return ownValue(context, {
    key: `${image.key}:shown ${width} ${height}`,
    name: 'small picture',
    needs: [rangeOf(context, step)],
    image,
    block: 256,
    bytes: width * height * (channels * 8 + 11),
    begin([range]) {
      const levels = given(range, Float64Array)
      const paint = painter(step)
      const sums = new Float64Array(width * height * channels)
      const counts = new Float64Array(width * height)
      return {
        add(tile) {
          const bytes = paint(tile, levels)
          const right = tile.x + tile.width
          const first = Math.floor((tile.x * width) / image.width)
          for (let y = 0, from = 0; y < tile.height; y++) {
            const row = (rows[tile.y + y] ?? 0) * width
            for (let column = first, x = tile.x; x < right; column++) {
              const end = Math.min(right, starts[column + 1] ?? right)
              const to = row + column
              const next = from + (end - x) * channels
              if (objects) {
                // A picture pixel shows any object that touches it.
                let found = -1
                for (let at = from; at < next; at += channels) if (bytes[at]) found = at
                if (found >= 0) {
                  counts[to] = 1
                  for (let c = 0; c < channels; c++) sums[to * channels + c] = bytes[found + c] ?? 0
                }
              } else {
                counts[to] = (counts[to] ?? 0) + end - x
                for (let c = 0; c < channels; c++) {
                  let sum = 0
                  for (let at = from + c; at < next; at += channels) sum += bytes[at] ?? 0
                  sums[to * channels + c] = (sums[to * channels + c] ?? 0) + sum
                }
              }
              from = next
              x = end
            }
          }
        },
        finish() {
          const data = new Uint8Array(width * height * 3)
          for (let i = 0; i < counts.length; i++) {
            const all = counts[i] || 1
            // Transparent pixels show white, as in a JPEG.
            const alpha = channels === 4 ? (sums[i * 4 + 3] ?? 0) / all / 255 : 1
            for (let c = 0; c < 3; c++) {
              const value = (sums[i * channels + (channels === 1 ? 0 : c)] ?? 0) / all
              data[i * 3 + c] = Math.round(value * alpha + 255 * (1 - alpha))
            }
          }
          return new Shown(data, width, height)
        },
      }
    },
  })
}

/** Write the numbers of table rows on their objects. The largest ones come first. */
function writeRows(
  canvas: Canvas,
  table: Table,
  { image, layout, southFirst }: Step,
  area: CropOptions,
) {
  const values = (name: string) => table.column(name)
  const across = values('centroidX')
  const down = values('centroidY')
  const areas = values('area')
  const point = (row: number) => stepPoint(layout, across[row] ?? 0, down[row] ?? 0)
  const x = (row: number) => point(row)[0] * (area.width / image.width)
  const y = (row: number) => {
    const from = point(row)[1] * (area.height / image.height)
    return southFirst ? area.height - from : from
  }
  const inside = (row: number) => {
    const [a, b] = [x(row), y(row)]
    return a >= 0 && b >= 0 && a <= area.width && b <= area.height
  }
  const rows = Array.from(areas, (_, row) => row).filter(inside)
  const largest = rows.sort((a, b) => (areas[b] ?? 0) - (areas[a] ?? 0)).slice(0, mostNumbers)
  // The largest object is written last, so its number is never covered.
  for (const row of largest.reverse()) canvas.mark(String(row), area.x + x(row), area.y + y(row))
  return { written: largest.length, all: rows.length }
}

const hasObjects = ({ columns }: Table) => columns.some(({ name }) => name === 'centroidX')

const words = (name: string) => name.replace(/[A-Z]/gu, (letter) => ` ${letter.toLowerCase()}`)

/** The size of what was opened, and what its picture shows when a pixel has several values. */
function openedAs({ image, components, layout, southFirst }: Step) {
  const { width, height } = sourceArea(layout, wholeArea(image))
  const plain = components.length === 1 || image.kind === 'color'
  return [
    `${width} x ${height}`,
    ...(southFirst ? ['north at the top'] : []),
    ...(plain ? [] : [`component 0: ${components[0]?.id}`]),
  ].join(', ')
}

/** Where the panels go. All of them fit into the largest picture that models take as it is. */
function gridOf(panels: number, wanted: number, tallest: (side: number) => number) {
  const across = Math.ceil(Math.sqrt(panels))
  const down = Math.ceil(panels / across)
  const room = (count: number) => Math.floor((largestSide - gap) / count) - gap
  for (let side = Math.min(wanted, room(across)); ; side--) {
    const scale = side < 240 ? 1 : 2
    const header = 20 * scale
    const picture = Math.max(tallest(side), Math.ceil(side / 2))
    if (picture + header > room(down) && side > 16) continue
    const cell = { width: side + gap, height: picture + header + gap }
    return {
      across,
      side,
      scale,
      header,
      picture,
      cell,
      width: across * cell.width + gap,
      height: down * cell.height + gap,
    }
  }
}

const zoomFor = ({ width, height }: Pick<Area, 'width' | 'height'>, side: number) =>
  Math.max(1, Math.floor(side / Math.max(width, height)))

/** Where a rectangle of the source lies in a picture of all of it. */
function placeIn({ layout, image, southFirst }: Step, box: Area, { width, height }: Shown) {
  const cover = sourceArea(layout, wholeArea(image))
  const across = width / cover.width
  const down = height / cover.height
  const top = southFirst ? cover.height - (box.y - cover.y) - box.height : box.y - cover.y
  const x = Math.min(width - 4, Math.floor((box.x - cover.x) * across))
  const y = Math.min(height - 4, Math.floor(top * down))
  return {
    x: Math.max(0, x),
    y: Math.max(0, y),
    width: Math.max(4, Math.min(width - x, Math.ceil(box.width * across))),
    height: Math.max(4, Math.min(height - y, Math.ceil(box.height * down))),
  }
}

/** One labelled PNG, or one step at full size. */
export async function lookOf(
  context: Context,
  { trail, steps, overview }: Followed,
  { panelSize = 320, single, region }: LookRequest,
  platform: PreviewPlatform,
): Promise<EngineValue<LookPicture>> {
  const last = trail.at(-1)
  const [opened] = trail
  if (!last || !opened) throw invalidInput('There is no image to show')
  const png = async (canvas: Canvas, panels: readonly LookPanel[]): Promise<LookPicture> => {
    const { data, width, height } = canvas
    const library = createImageLibraryForPlatform([pngCodec], platform)
    const image = library.fromRaw(data, { width, height, format: 'rgb8', ownership: 'borrow' })
    return { bytes: await image.png().toBuffer({}), mimeType: 'image/png', width, height, panels }
  }
  const titleOf = (index: number) => {
    const { block = 'open', name } = steps[index - 1] ?? {}
    return { step: index, block, ...(name ? { name } : {}) }
  }
  const measured = trail.findLast(({ table, runs }) => table && runs)
  // The numbers belong to places that a new picture does not have.
  const numbered = measured?.layout.picture === last.layout.picture ? measured?.table : undefined
  const { automatic } = last
  const found = automatic.map(({ value }) => value)
  const captionOf = (index: number, numbers: readonly unknown[], table?: unknown) => {
    const { block, name } = titleOf(index)
    const step = steps[index - 1]
    const title = `${index} ${block}${name ? ` as ${name}` : ''}`
    if (!step) return { title, detail: openedAs(opened) }
    const used = savedProgram(steps, last, numbers)[index - 1]?.[block]
    const values = isObject(used) ? used : {}
    const parts = [
      ...(table instanceof Table && hasObjects(table) ? [`${count(table.rowCount)} found`] : []),
      settingsOf(step, 'x' in values ? undefined : { ...step.values, ...values }),
    ]
    return { title, detail: parts.filter(Boolean).join(', ') }
  }

  if (single) {
    const part = region ? partOf(context, last, region) : last
    const { width, height } = part.image
    if (Math.max(width, height) > largestSide)
      throw invalidInput(
        `This step has ${count(width)} x ${count(height)} pixels here. Set "region" to a part of at most ${count(largestSide)} pixels a side, or leave out "step" and "region" for small pictures.`,
      )
    const picture = shrunk(context, part, largestSide)
    const needs = [picture, ...(numbered ? [numbered] : []), ...found]
    return ownValue(context, {
      key: `${picture.key}:look ${numbered?.key ?? ''}`,
      name: 'look',
      needs,
      block: 0,
      bytes: 6 * width * height,
      begin: ([made, ...rest]) => ({
        finish() {
          const shown = given(made, Shown)
          const canvas = new Canvas(width, height)
          canvas.picture(shown, 0, 0, 1)
          const area = { x: 0, y: 0, width, height }
          const [table] = numbered ? rest : []
          const numbers = rest.slice(numbered ? 1 : 0)
          if (table instanceof Table && hasObjects(table)) writeRows(canvas, table, part, area)
          const { title, detail } = captionOf(steps.length, numbers, last.table ? table : undefined)
          return png(canvas, [
            { ...titleOf(steps.length), caption: detail ? `${title}: ${detail}` : title, area },
          ])
        },
      }),
    })
  }

  // A step that draws a new picture counts pixels of its own, so it is shown whole.
  const inSource = trail.findLast(({ layout }) => !layout.picture) ?? opened
  const area = sourceArea(inSource.layout, wholeArea(inSource.image))
  const cover = sourceArea(opened.layout, wholeArea(opened.image))
  const all = await overview(panelSize)
  const whole = all && sourceArea(all.layout, wholeArea(all.image))
  const kept = whole && (area.width < whole.width || area.height < whole.height)
  const shown = trail.map((step, i) =>
    i === 0 && all && kept
      ? all
      : step.layout.picture
        ? step
        : partOf(context, step, i ? area : cover),
  )
  // Without a picture of everything, the first one shows the same part as the others.
  if (!kept && shown[0]) shown[0] = partOf(context, opened, area)
  const parts = shown.map(({ image }) => image)
  const tallest = (side: number) =>
    Math.max(
      ...parts.map((image) => {
        const size = sizeWithin(image, side)
        return size.height * zoomFor(size, side)
      }),
    )
  const { across, side, scale, header, picture, cell, width, height } = gridOf(
    trail.length,
    panelSize,
    tallest,
  )
  const tables = trail.map(({ table }, i) => (table !== trail[i - 1]?.table ? table : undefined))
  // Statistics gives its image on, so its panel shows the numbers. Objects have too many.
  const text = tables.map(
    (table, i) => table && !trail[i]?.runs && trail[i]?.image === trail[i - 1]?.image,
  )
  const pictures = shown.map((step, i) => (text[i] ? undefined : shrunk(context, step, side)))
  const needs: EngineValue[] = [...pictures, ...tables, numbered, ...found].filter(
    (value) => value !== undefined,
  )
  return ownValue(context, {
    key: `look ${side} ${needs.map(({ key }) => key).join(' ')} ${JSON.stringify(steps.map(({ values, name }) => [values, name]))}`,
    name: 'look',
    needs,
    block: 0,
    bytes: 6 * width * height,
    begin: (made) => ({
      finish() {
        const get = (value: EngineValue | undefined) =>
          value ? made[needs.indexOf(value)] : undefined
        const canvas = new Canvas(width, height)
        const numbers = found.map(get)
        const panels = trail.map((_, i): LookPanel => {
          const table = get(tables[i])
          const { title, detail } = captionOf(i, numbers, table)
          const x = gap + (i % across) * cell.width
          const y = gap + Math.floor(i / across) * cell.height
          canvas.text(title, x, y, scale, side)
          canvas.text(detail, x, y + 9 * scale, scale, side)
          const top = y + header
          const base = { ...titleOf(i), caption: detail ? `${title}: ${detail}` : title }
          if (text[i] && table instanceof Table) {
            const lines = table.columns
              .slice(4)
              .map(
                ({ name, values, unit }) => `${words(name)} ${short(values[0] ?? 0)} ${unit ?? ''}`,
              )
            for (const [row, line] of lines.entries())
              canvas.text(line, x, top + row * 10 * scale, scale, side)
            return { ...base, area: { x, y: top, width: side, height: picture } }
          }
          const small = given(get(pictures[i]), Shown)
          const zoom = zoomFor(small, side)
          canvas.picture(small, x, top, zoom)
          const place = { x, y: top, width: small.width * zoom, height: small.height * zoom }
          const step = shown[i]
          if (step && i === 0 && kept) {
            const box = placeIn(step, area, small)
            canvas.frame({
              x: x + box.x * zoom,
              y: top + box.y * zoom,
              width: box.width * zoom,
              height: box.height * zoom,
            })
          }
          const rows = get(numbered)
          if (step && i === trail.length - 1 && rows instanceof Table && hasObjects(rows))
            writeRows(canvas, rows, step, place)
          return { ...base, area: place }
        })
        return png(canvas, panels)
      },
    }),
  })
}
