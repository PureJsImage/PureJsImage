import { throwIfAborted } from '../abort.ts'
import { draw, labels } from '../blocks/shared/label.ts'
import { advance, letterOf } from '../blocks/shared/letters.ts'
import type { Tile } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { pagePng } from '../pdf-pages/gray-png.ts'
import type { OpenOptions } from '../pdf-pages/index.ts'
import type { TextFile } from '../pdf-pages/read-many.ts'
import { across, type Crop, cropsOf, down, type Pictures } from './check-crops.ts'
import { CheckPlaces, type Place, perSheet, type Readings, type Strip } from './check-places.ts'
import type { Host } from './host.ts'

const font = 13
/** Keep the end of the file name and the start of the reading. Show missing letters by code. */
function shortLabel(text: string, width: number, end = false) {
  const parts = Array.from(end ? text.slice(-256) : text.slice(0, 256), (c) =>
    letterOf(c) ? c : `[U+${c.codePointAt(0)?.toString(16).toUpperCase()}]`,
  )
  let used = 0
  let result = ''
  for (const part of end ? parts.reverse() : parts) {
    for (const c of part) {
      const letter = letterOf(c)
      if (letter) used += advance(letter, font)
    }
    if (used > width - 22) return end ? `...${result}` : `${result}...`
    result = end ? part + result : result + part
  }
  return result
}

function reading({ text, kind }: Place) {
  return kind === 'hidden' ? `[hidden ${text}]` : kind === 'crossed' ? `~~${text}~~` : `[? ${text}]`
}

function caption(make: ReturnType<typeof labels>, tile: Tile, strip: Strip, x: number, y: number) {
  const page = `  p. ${strip.page}`
  const line = (s: string) => make(s, across - 20, 23, font)
  const name = shortLabel(strip.file.name, 340 - line(page).width, true)
  const file = line(name + page)
  file.paint(tile, x + 9, y + 4, 0xd6f1ff)
  const value = shortLabel(strip.marks.map(reading).join('   '), across - file.width - 45)
  line(value).paint(tile, x + file.width + 30, y + 4, 0xffffff)
}

function paste(tile: Tile & { data: Uint8Array }, crop: Crop, x: number, y: number) {
  const { data, width, height } = crop
  for (let row = 0, from = 0; row < height; row++, from += 3 * width)
    tile.data.set(data.subarray(from, from + 3 * width), (y + row) * tile.stride + 3 * x)
  // Preserve ink that crosses the frame, including a strike through the value.
  const edge = (col: number, row: number) => {
    const i = row * tile.stride + 3 * col
    if (
      Number(tile.data[i]) < 100 ||
      Number(tile.data[i + 1]) < 100 ||
      Number(tile.data[i + 2]) < 100
    )
      return
    tile.data[i] = 226
    tile.data[i + 1] = 73
    tile.data[i + 2] = 20
  }
  for (const box of crop.frames) {
    const left = x + box.x,
      top = y + box.y
    for (const row of [top, top + box.height - 1])
      for (let i = 0; i < box.width; i++) edge(left + i, row)
    for (const col of [left, left + box.width - 1])
      for (let i = 0; i < box.height; i++) edge(col, top + i)
  }
}

export function sheetsOf(plan: CheckPlaces, options: OpenOptions) {
  return drawSheets(plan, options, async (source, settings) =>
    (await import('../pdf-pages/text-picture.ts')).grayPages(source, settings),
  )
}

export async function drawSheets(plan: CheckPlaces, options: OpenOptions, picturesOf?: Pictures) {
  const strips = plan.strips
  const { crops, notes } = await cropsOf(strips, options, picturesOf)
  const shown = strips.filter((strip) => crops.has(strip))
  const sheets: Uint8Array[] = []
  const make = labels()
  let places = 0
  for (let i = 0; i < shown.length; i += perSheet) {
    throwIfAborted(options.signal)
    const group = shown.slice(i, i + perSheet)
    const columns = group.length > 10 ? 2 : 1
    const width = columns * across,
      height = down * Math.ceil(group.length / columns)
    const data = new Uint8Array(width * height * 3).fill(255)
    const tile = { x: 0, y: 0, width, height, stride: 3 * width, channels: 3, data }
    for (const [n, strip] of group.entries()) {
      const crop = crops.get(strip)
      if (!crop) continue
      places += strip.marks.length
      const x = (n % columns) * across,
        y = Math.floor(n / columns) * down
      draw(tile, { x: x + 3, y, width: across - 6, height: 25 }, 0x193552)
      caption(make, tile, strip, x, y)
      paste(tile, crop, x + 8, y + 28)
      crops.delete(strip)
    }
    sheets.push(await pagePng(tile, 3))
  }
  return { sheets, shown: places, omitted: plan.total - places, notes: [...plan.notes, ...notes] }
}

export type SheetOptions = Pick<OpenOptions, 'limits' | 'fonts' | 'signal'> & {
  readonly name?: string
}

export function sheetFile(name: string, host: Host, options: SheetOptions): TextFile {
  return {
    name,
    async open() {
      const { input } = await host.resolve(options)
      if ('openSession' in input) throw invalidInput('Pass the original file.')
      return input
    },
  }
}

export async function sheetsFor<Input extends import('../source.ts').ImageInput | string | URL>(
  file: Input | ((name: string) => Input),
  host: (file: Input) => Host,
  result: Readings,
  options: SheetOptions,
) {
  return sheetsOf(await planFor(file, host, result, options), options)
}

export async function planFor<Input extends import('../source.ts').ImageInput | string | URL>(
  file: Input | ((name: string) => Input),
  host: (file: Input) => Host,
  result: Readings,
  options: SheetOptions,
) {
  const plan = new CheckPlaces()
  const name =
    options.name ??
    (typeof file === 'string'
      ? file
      : typeof File === 'function' && file instanceof File
        ? file.name
        : 'PDF')
  if ('tables' in result) {
    if (typeof file === 'function') throw invalidInput('Pass the original file for a table.')
    plan.tables(sheetFile(name, host(file), options), result)
  } else {
    let source: TextFile | undefined
    let previous: string | undefined
    for await (const page of 'file' in result ? [result] : result) {
      throwIfAborted(options.signal)
      if ('error' in page) throw invalidInput(page.error)
      if (!source || previous !== page.file) {
        previous = page.file
        if (typeof file === 'function') {
          const name = page.file
          source = { name, open: () => sheetFile(name, host(file(name)), options).open() }
        } else {
          if (source)
            throw invalidInput('For several files pass a function that returns each file by name.')
          source = sheetFile(options.name ?? page.file, host(file), options)
        }
      }
      plan.text(source, page)
    }
  }
  return plan
}
