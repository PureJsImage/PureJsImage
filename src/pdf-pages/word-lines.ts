import { type Turn, turnedBack } from '../cite/turn.ts'
import type { Area } from '../readers/pdf/pixels.ts'
import { type CheckedWord, shapeWarnings } from './page-reader.ts'
import { type Letter, lines, type Word } from './words.ts'

/**
 * Where the ink of a letter starts and ends, in parts of the size of its font above the baseline.
 * Programs give boxes around the ink, so `a` has a lower box than `b`. The rows and headings of a
 * table need the size and the baseline.
 */
const shapes: readonly (readonly [letters: RegExp, top: number, bottom: number])[] = [
  [/[gpqyçµ]/u, 0.52, -0.2],
  [/[jQ()[\]{}|/\\§]/u, 0.72, -0.15],
  [/[,;]/u, 0.1, -0.12],
  [/[-‐-―−~=+<>×·÷•]/u, 0.35, 0.2],
  [/[._…]/u, 0.1, 0],
  [/["'*°^‘’“”´`²³¹]/u, 0.72, 0.42],
  [/[acemnorsuvwxz:]/u, 0.52, 0],
]
const usual = [0.7, 0] as const
/** A lower box does not show the size of the letters. */
const leastShape = 0.4

/**
 * The space that a font leaves beside the ink of a letter, in parts of its size. Without it the gap in
 * `48 816` looks like the gap between two numbers.
 */
const besideOf = (letter: string | undefined) => (letter === '1' ? 0.11 : 0.05)

/** Wide and narrow letters, for the place of each word in a line that came as one piece. */
const widthOf = (letter: string) =>
  /[ijlItfr.,:;'!|()[\]\s]/u.test(letter) ? 0.5 : /[mwMW]/u.test(letter) ? 1.5 : 1

/** Some programs give a whole line with one box. */
function split(line: CheckedWord): readonly CheckedWord[] {
  if (!/\s/u.test(line.text)) return [line]
  const letters = [...line.text]
  const unit = line.width / letters.reduce((sum, letter) => sum + widthOf(letter), 0)
  const words: CheckedWord[] = []
  let [text, x, at] = ['', line.x, line.x]
  for (const letter of [...letters, ' ']) {
    if (/\s/u.test(letter)) {
      if (text) words.push({ ...line, text, x, width: at - x })
      text = ''
    } else {
      if (!text) x = at
      text += letter
    }
    at += widthOf(letter) * unit
  }
  return words
}

interface Sized extends CheckedWord {
  /** Size of the font, when the letters show it. */
  readonly size: number | undefined
  readonly bottom: number
  readonly tall: number
}

function sized(word: CheckedWord): Sized {
  let top = -1
  let bottom = 1
  for (const letter of word.text) {
    const [, high, low] = shapes.find(([letters]) => letters.test(letter)) ?? [0, ...usual]
    top = Math.max(top, high)
    bottom = Math.min(bottom, low)
  }
  const tall = Math.max(0.1, top - bottom)
  return { ...word, size: tall < leastShape ? undefined : word.height / tall, bottom, tall }
}

const middle = (values: readonly number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]

/** The angle of the lines on a page that was not straight in the scanner. */
function tiltOf(words: readonly Sized[]) {
  const angles: number[] = []
  // Neighbors in the order of the reader are nearly always neighbors on the page.
  for (const [i, word] of words.entries()) {
    const next = words[i + 1]
    if (!next || !word.size || !next.size) continue
    const across = next.x + next.width / 2 - word.x - word.width / 2
    const gap = next.x - word.x - word.width
    const base = (one: Sized) => one.y + one.height + one.bottom * (one.size ?? 0)
    const down = base(next) - base(word)
    if (gap < -0.5 * word.size || gap > 2 * word.size || across < word.size) continue
    if (Math.abs(down) < 0.12 * across) angles.push(down / across)
  }
  return angles.length < 8 ? 0 : Math.atan(middle(angles) ?? 0)
}

const cells = 512
/** Tells whether stored words cover most of a box on the page. */
function coverOf(stored: readonly (readonly Word[])[], page: Pick<Area, 'width' | 'height'>) {
  const taken = new Uint8Array(cells * cells)
  const [across, down] = [cells / page.width, cells / page.height]
  for (const line of stored)
    for (const [, x, y, width, height] of line) {
      const left = Math.max(0, Math.floor(x * across))
      const right = Math.min(cells, Math.ceil((x + width) * across))
      const bottom = Math.min(cells, Math.ceil((y + height) * down))
      for (let row = Math.max(0, Math.floor(y * down)); row < bottom && left < right; row++)
        taken.fill(1, row * cells + left, row * cells + right)
    }
  return ({ x, y, width, height }: Area) => {
    let hits = 0
    for (let j = 1; j <= 3; j++)
      for (let i = 1; i <= 5; i++) {
        const row = Math.floor((y + (height * j) / 4) * down)
        hits += taken[row * cells + Math.floor((x + (width * i) / 6) * across)] ?? 0
      }
    return hits > 7
  }
}

/** Words that go up or down along an edge have high boxes. */
const isLevel = (line: readonly Word[]) =>
  !line.some(([text, , , width, height]) => text.length > 2 && height > width)

/**
 * Put words from a picture into lines, in the same way as the stored words of a page. `turn` made the
 * words upright, and `page` is the size of the page before that. `stored` holds words of the file on
 * the same page. They stay, and what the reader gave at their places is left out.
 */
export function wordLines(
  words: readonly CheckedWord[],
  scale: number,
  turn: Turn,
  page: Pick<Area, 'width' | 'height'>,
  region: Area,
  rotated: boolean,
  warn: (message: string) => void,
  batch = false,
  stored: readonly Word[][] = [],
) {
  const all = words.flatMap(split).map(sized)
  const size = middle(all.flatMap((word) => word.size ?? [])) ?? middle(all.map((w) => w.height))
  const tilt = tiltOf(all)
  const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)]
  // The way of the lines on the page.
  const [dx, dy] =
    turn === 90
      ? [sin, -cos]
      : turn === 180
        ? [-cos, -sin]
        : turn === 270
          ? [-sin, cos]
          : [cos, sin]
  const letters: Letter[] = []
  const fromFile = new Set<Letter>()
  const own = stored.map((line) =>
    line.map(([text, x, y, w, h]): Word => [text, x + region.x, y + region.y, w, h]),
  )
  const isStored = own.length ? coverOf(own, page) : undefined
  const isBeside = (line: readonly Word[]) => !turn && isLevel(line)
  for (const line of own.filter(isBeside))
    for (const [text, x, y, w, h] of line) {
      const box = { left: x, right: x + w, top: y, bottom: y + h }
      const place = { dx: 1, dy: 0, start: x, end: x + w, base: y + 0.8 * h, size: h }
      const letter = { ...box, ...place, text, raised: false, space: 0 }
      letters.push(letter, { ...letter, text: ' ' })
      fromFile.add(letter)
    }
  for (const word of all) {
    const { text, x, y, width, height, bottom, tall, confidence, size: own = size ?? height } = word
    // A dash has a flat box. Its middle says where the line is.
    const flat = height / tall > 1.6 * own || height / tall < own / 1.6
    const line = flat ? y + height / 2 + (bottom + tall / 2) * own : y + height + bottom * own
    const high = own * scale
    const before = besideOf(text[0]) * own
    const wide = before + width + besideOf(text.at(-1)) * own
    const from = x - before
    const across = wide * scale
    const base = line * scale
    const top = Math.min(y * scale, base - 0.8 * high)
    const bottomEdge = Math.max((y + height) * scale, base + 0.2 * high)
    const area = { x: from * scale, y: top, width: across, height: bottomEdge - top }
    const seen = turnedBack(area, page, turn)
    const { x: u, y: v } = turnedBack(
      { x: (from + wide / 2) * scale, y: base, width: 0, height: 0 },
      page,
      turn,
    )
    const box = {
      left: Math.max(region.x, seen.x),
      right: Math.min(region.x + region.width, seen.x + seen.width),
      top: Math.max(region.y, seen.y),
      bottom: Math.min(region.y + region.height, seen.y + seen.height),
    }
    if (box.right <= box.left || box.bottom <= box.top || isStored?.(seen)) continue
    const start = u * dx + v * dy - across / 2
    const place = {
      dx,
      dy,
      start,
      end: start + across,
      base: v * dx - u * dy,
      size: high,
      raised: false,
      space: 0,
      confidence,
      shapeWarning: word.shapeWarning,
    }
    // A space keeps the words of the reader apart.
    letters.push({ ...box, ...place, text }, { ...box, ...place, text: ' ' })
  }
  const origins: Letter[][] = []
  const read = lines(letters, region, rotated, warn, origins, batch)
  const rest = stored.filter((_, i) => !isBeside(own[i] ?? []))
  for (const [i, line] of origins.entries())
    for (const [j, { shapeWarning }] of line.entries()) {
      const entry = read[i]?.[j]
      if (entry && shapeWarning) shapeWarnings.set(entry, shapeWarning)
    }
  return {
    lines: [...read, ...rest],
    /** Whether the reader gave one of them. */
    isRead: origins.some((line) => line.some((word) => !fromFile.has(word))),
    confidence: [
      ...origins.map((line) => line.map((word) => word.confidence ?? null)),
      ...rest.map((line) => line.map(() => null)),
    ],
  }
}
