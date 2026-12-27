import { quoted } from '../cite/choose.ts'
import { readerWarnings } from '../pdf-pages/checked-words.ts'
import type { Gray } from '../pdf-pages/marks.ts'
import type { ReadWord } from '../pdf-pages/page-reader.ts'
import { createResizeTransform } from '../resize.ts'
import type { Strip } from './caption.ts'

/** Keep the words on either side. Alone, even a clear number can read differently. */
function bands(words: readonly ReadWord[], height: number) {
  const parts: Strip[] = []
  for (const { y, height: h } of words.toSorted((a, b) => a.y - a.height - (b.y - b.height))) {
    const from = Math.max(0, Math.floor(y - h))
    const to = Math.min(height, Math.ceil(y + 2 * h))
    const last = parts.at(-1)
    if (last && last.to >= from)
      parts[parts.length - 1] = { from: last.from, to: Math.max(last.to, to) }
    else parts.push({ from, to })
  }
  return parts
}

/** Join the rows before resizing so one call can check all the numbers. */
async function* rows({ width, data }: Gray, parts: readonly Strip[]) {
  let y = 0
  for (const { from, to } of parts) {
    yield {
      x: 0,
      y,
      width,
      height: to - from,
      format: 'gray8' as const,
      stride: width,
      data: data.subarray(from * width, to * width),
    }
    y += to - from
  }
}

async function anotherSize(gray: Gray, parts: readonly Strip[]) {
  const down = parts.reduce((sum, part) => sum + part.to - part.from, 0)
  // Between the original and the doubled caption. Limit the extra picture to two million pixels.
  const width = Math.round(gray.width * 1.5)
  const height = Math.round(down * 1.5)
  if (width > 12000 || height > 12000 || width * height > 2e6) return
  const resize = createResizeTransform(gray.width, down, 'gray8', { width, height, fit: 'fill' })
  const data = new Uint8Array(width * height)
  for await (const block of resize.apply(rows(gray, parts))) {
    for (let y = 0; y < block.height; y++) {
      const start = y * block.stride
      data.set(block.data.subarray(start, start + width), (block.y + y) * width)
    }
    block.release?.()
  }
  return { data, width, height, across: width / gray.width, down: height / down }
}

/** A label or unit can join a number at one size. Ignore a change of spacing. */
function numberIn(text: string) {
  const values = text.replaceAll('−', '-').match(/[+-]?[.,]?\d+(?:[.,]\d+)*/gu)
  return values?.length === 1 ? values[0] : undefined
}

function overlaps(a: number, w: number, b: number, v: number) {
  return Math.min(a + w, b + v) - Math.max(a, b) > Math.min(w, v) / 2
}

/** Return true if a single number could be compared at this place. */
function compare(word: ReadWord, other: readonly ReadWord[], xScale = 1, yScale = 1, offset = 0) {
  const matches = other.filter(
    (w) =>
      overlaps(word.x * xScale, word.width * xScale, w.x, w.width) &&
      overlaps((word.y - offset) * yScale, word.height * yScale, w.y, w.height) &&
      /\d/u.test(w.text),
  )
  const [second] = matches
  if (!second || matches.length !== 1 || second.text.length > 40) return false
  const value = numberIn(second.text)
  if (!value) return false
  if (numberIn(word.text) !== value)
    readerWarnings.set(
      word,
      `The reader gave ${quoted(word.text)}. A second look at another size reads ${quoted(second.text)}.`,
    )
  return true
}

export async function checkReadings(
  gray: Gray,
  numbers: readonly ReadWord[],
  doubled: readonly ReadWord[],
  read: (part: Gray) => Promise<readonly ReadWord[]>,
) {
  const again: ReadWord[] = []
  for (const word of numbers) {
    const { text, y, height } = word
    if (text.length > 40 || !numberIn(text) || !(y >= 0 && height > 0 && y + height <= gray.height))
      continue
    if (!compare(word, doubled)) again.push(word)
  }
  if (!again.length) return
  const parts = bands(again, gray.height)
  const picture = await anotherSize(gray, parts)
  if (!picture) return
  const other = await read(picture)
  let y = 0
  for (const { from, to } of parts) {
    for (const word of again)
      if (word.y >= from && word.y < to)
        compare(word, other, picture.across, picture.down, from - y)
    y += to - from
  }
}
