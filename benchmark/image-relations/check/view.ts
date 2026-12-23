import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'
import sharp from 'sharp'
import { convert, openView } from '../../../src/index.ts'
import { seed } from '../pairs.ts'
import {
  brightness,
  decoded,
  encoder,
  type Line,
  lettering,
  type Mask,
  moved,
  type Picture,
  stamp,
  strokes,
} from './draw.ts'
import { type Inputs, isHeld, pictures } from './inputs.ts'
import { type Random, random } from './random.ts'
import type { Answer } from './score.ts'
import type { Result, Task } from './task.ts'

type Shown = Awaited<ReturnType<typeof openView>>['overview']

/** The letters of the test in which two models read codes. None looks like another one. */
const alphabet = [...'ACDEFGHJKLMNPRTUVWXY34679']
/** Capitals are this high for a font size of 1. */
const capital = 0.72

interface Mark {
  readonly kind: 'code' | 'small code' | 'triangle' | 'gap'
  readonly text: string
  /** The first corner in pixels of the file. */
  readonly x: number
  readonly y: number
  /** Height of the capitals, length of the triangle or of the line. */
  readonly size: number
}

/** Lines of a mark with its first corner at (0, 0), its size, and the width of its lines. */
function drawing({ kind, size }: Pick<Mark, 'kind' | 'size'>, text: string) {
  if (kind === 'triangle') {
    const [a, b, c] = [0.1 * size, 0.5 * size, 0.9 * size]
    const lines: Record<string, Line[]> = {
      up: [
        [a, c, b, a],
        [b, a, c, c],
        [c, c, a, c],
      ],
      down: [
        [a, a, b, c],
        [b, c, c, a],
        [c, a, a, a],
      ],
      left: [
        [c, a, a, b],
        [a, b, c, c],
        [c, c, c, a],
      ],
      right: [
        [a, a, c, b],
        [c, b, a, c],
        [a, c, a, a],
      ],
    }
    return { lines: lines[text] ?? [], thick: 0.15 * size, width: size, height: size }
  }
  if (kind === 'gap') {
    // A line of 40 with a gap of 1.6 at one of four places.
    const unit = size / 40
    const at = 8 * (Number(text) + 1) * unit
    const lines: Line[] = [
      [unit, 2 * unit, at - 1.3 * unit, 2 * unit],
      [at + 1.3 * unit, 2 * unit, 39 * unit, 2 * unit],
    ]
    return { lines, thick: unit, width: size, height: 4 * unit }
  }
  return {
    lines: lettering(text, size),
    thick: size / 7,
    width: size * (text.length - 1 / 3),
    height: size,
  }
}
const choices: Readonly<Record<Mark['kind'], readonly string[]>> = {
  code: alphabet,
  'small code': alphabet,
  triangle: ['up', 'down', 'left', 'right'],
  gap: ['0', '1', '2', '3'],
}

/** Draw a mark on the flattest of some places. */
function put(
  page: Picture,
  gray: Float32Array,
  kind: Mark['kind'],
  size: number,
  numbers: Random,
  taken: Mark[],
) {
  const text = kind.endsWith('code')
    ? Array.from({ length: 5 }, () => numbers.pick(alphabet)).join('')
    : numbers.pick(choices[kind])
  const { lines, thick, width, height } = drawing({ kind, size }, text)
  const [w, h] = [Math.ceil(width + 2 * thick), Math.ceil(height + 2 * thick)]
  const gap = Math.round(page.width / 40)
  let best: { x: number; y: number; mean: number; spread: number } | undefined
  for (let i = 0; i < 200; i++) {
    const x = numbers.whole(gap, page.width - w - gap)
    const y = numbers.whole(gap, page.height - h - gap)
    if (taken.some((mark) => Math.abs(mark.x - x) < 8 * gap && Math.abs(mark.y - y) < 3 * gap))
      continue
    let [sum, squares, count] = [0, 0, 0]
    for (let v = y; v < y + h; v += 3)
      for (let u = x; u < x + w; u += 3) {
        const value = Number(gray[v * page.width + u])
        sum += value
        squares += value * value
        count++
      }
    const mean = sum / count
    const spread = squares / count - mean * mean
    if (!best || spread < best.spread) best = { x, y, mean, spread }
  }
  if (!best) throw new Error('No room for a mark')
  const ink = strokes(moved(lines, thick, thick), thick, w, h)
  stamp(page, best.x, best.y, ink, best.mean > 110 ? [20, 20, 24] : [240, 240, 240])
  taken.push({ kind, text, x: best.x + thick, y: best.y + thick, size })
}

/** How well a part of a picture agrees with a drawing, from -1 to 1. Light on dark counts too. */
function agreement(gray: Float32Array, width: number, left: number, top: number, mask: Mask) {
  let [a, b, aa, bb, ab] = [0, 0, 0, 0, 0]
  const count = mask.width * mask.height
  for (let y = 0, i = 0; y < mask.height; y++)
    for (let x = 0; x < mask.width; x++, i++) {
      const u = gray[(top + y) * width + left + x] ?? 0
      const v = mask.data[i] ?? 0
      a += u
      b += v
      aa += u * u
      bb += v * v
      ab += u * v
    }
  const spread = (count * aa - a * a) * (count * bb - b * b)
  return spread > 0 ? Math.abs(count * ab - a * b) / Math.sqrt(spread) : 0
}

/**
 * Every mark of the first run had 0.91 or more. In an overview with a fifth fewer pixels on each
 * side, half of the codes had less than 0.9.
 */
const clearEnough = 0.9

/**
 * Read a mark by comparing it with every choice, at most two pixels from the place that `fromFile`
 * names. So a wrong position is a miss too. This reader knows the letters, their size and their
 * place, and a model does not. So it also says how well the pixels agree with a perfect drawing of
 * this size, from 0 to 1. A blurred or a jagged picture has a lower number long before a letter is
 * read wrong.
 */
function readMark(shown: Shown, gray: Float32Array, mark: Mark) {
  const s = 1 / shown.scale
  const whole = drawing(mark, mark.text)
  const middle = shown.fromFile(mark.x + whole.width / 2, mark.y + whole.height / 2)
  if (!middle) return { text: 'not shown', clear: 0 }
  const size = mark.size * s
  const cells = mark.kind.endsWith('code') ? [...mark.text].map((_, i) => i * size) : [0]
  // Steps of half a pixel give four different drawings of each choice for one place.
  const masks = new Map<string, Mask>()
  const drawn = (choice: string, dx: number, dy: number) => {
    const key = `${choice} ${dx.toFixed(4)} ${dy.toFixed(4)}`
    const known = masks.get(key)
    if (known) return known
    const { lines, thick, width, height } = drawing({ kind: mark.kind, size }, choice)
    const [w, h] = [Math.ceil(width) + 3, Math.ceil(height) + 3]
    const mask = strokes(moved(lines, dx, dy), thick, w, h)
    masks.set(key, mask)
    return mask
  }
  let best = { text: '', clear: 0 }
  for (let dy = -2; dy <= 2; dy += 0.5)
    for (let dx = -2; dx <= 2; dx += 0.5) {
      let sum = 0
      let text = ''
      for (const cell of cells) {
        const left = middle.x + 0.5 - (whole.width * s) / 2 + dx + cell
        const top = middle.y + 0.5 - (whole.height * s) / 2 + dy
        const [x, y] = [Math.floor(left) - 1, Math.floor(top) - 1]
        let near = { score: -1, choice: '?' }
        for (const choice of choices[mark.kind]) {
          const mask = drawn(choice, left - x, top - y)
          const score = agreement(gray, shown.width, x, y, mask)
          if (score > near.score) near = { score, choice }
        }
        sum += near.score
        text += near.choice
      }
      if (sum / cells.length > best.clear) best = { text, clear: sum / cells.length }
    }
  return best
}

const grayOf = async ({ bytes }: Shown) => brightness(await decoded(sharp(bytes)))

async function looked(name: string, held: boolean, picture: Picture): Promise<Result> {
  const { width, height } = picture
  const numbers = random(seed(name))
  // Pixels of the file for one pixel of a picture of 1,568 tokens, by the rule of December 2026.
  // The sizes of the marks must not depend on the code that this check measures.
  const pixel = Math.max(1, Math.max(width, height) / 1568, Math.sqrt((width * height) / 1568) / 28)
  const marks: Mark[] = []
  const gray = brightness(picture)
  for (const [kind, sizes] of [
    ['code', [10, 10, 12, 14]],
    ['small code', [4, 5, 5]],
    ['triangle', [6, 7, 8, 9]],
    ['gap', [40, 40, 40]],
  ] as const)
    for (const size of sizes)
      put(picture, gray, kind, size * pixel * (kind.endsWith('code') ? capital : 1), numbers, marks)
  const file = await encoder(picture).png({ compressionLevel: 1 }).toBuffer()
  const view = await openView(file)
  const answers: Answer[] = []
  const say = (row: string, id: string, right: boolean, detail: string) =>
    answers.push({
      row: `view, ${row}`,
      id: `${name} ${id}`,
      held,
      asked: 1,
      right: right ? 1 : 0,
      wrong: 0,
      ...(right ? {} : { detail }),
    })
  try {
    const { overview } = view
    const shown = await grayOf(overview)
    for (const mark of marks) {
      const { kind, text, x, y, size } = mark
      const id = `${kind} ${text} at ${Math.round(x)},${Math.round(y)}`
      if (kind === 'small code') {
        const area = {
          x: Math.max(0, Math.round(x - 2 * size)),
          y: Math.max(0, Math.round(y - 4 * size)),
        }
        const part = await view.zoom({
          ...area,
          width: Math.min(width - area.x, Math.round(9 * size)),
          height: Math.min(height - area.y, Math.round(9 * size)),
        })
        const read = readMark(part, await grayOf(part), mark)
        say('codes in a zoom', id, read.text === text, `read ${read.text}`)
      } else {
        const read = readMark(overview, shown, mark)
        const row = kind === 'code' ? 'codes in the overview' : 'small marks in the overview'
        const right = read.text === text && read.clear >= clearEnough
        say(row, id, right, `read ${read.text}, agreement ${read.clear.toFixed(3)}`)
      }
      const there = overview.fromFile(x, y)
      const back = there && overview.toFile(there.x, there.y)
      const off = back ? Math.hypot(back.x - x, back.y - y) : Number.POSITIVE_INFINITY
      const near = off <= 0.01 * Math.max(width, height)
      say('positions within 1%', id, near, `${off.toFixed(1)} pixels off`)
    }
    // The text names the sizes below which words and codes cannot be read: 6 and 10 pixels.
    const named = [...view.hidden.matchAll(/(\d[\d,]*) pixels/g)].map((match) =>
      Number(match[1]?.replaceAll(',', '')),
    )
    const good = [6, 10].every((size) =>
      named.some((value) => Math.abs(value - size * overview.scale) <= 1),
    )
    say('sizes named in hidden', 'hidden', good, view.hidden)
  } finally {
    await view.close()
  }
  return { answers, digest: createHash('sha256').update(file).digest('hex') }
}

/** A drawing of 9,000 by 6,000 pixels: thin lines on paper. */
function drawnPlan(): Picture {
  const [width, height] = [9000, 6000]
  const numbers = random(55)
  const lines: Line[] = []
  for (let i = 0; i < 60; i++) {
    let [x, y] = [numbers.whole(100, width - 100), numbers.whole(100, height - 100)]
    for (let k = 0; k < 5; k++) {
      const [u, v] =
        k % 2 ? [x, numbers.whole(100, height - 100)] : [numbers.whole(100, width - 100), y]
      lines.push([x, y, u, v])
      x = u
      y = v
    }
  }
  const page = { width, height, data: new Float32Array(3 * width * height).fill(250) }
  stamp(page, 0, 0, strokes(lines, 4, width, height), [32, 32, 32])
  return page
}

export function viewTasks(inputs: Inputs): Task[] {
  const { web } = pictures(inputs)
  const large = (file: string | Uint8Array) =>
    // 24 million pixels are enough. More would only take longer.
    decoded(sharp(file).resize(6000, 4000, { fit: 'inside', withoutEnlargement: true }))
  const list: [string, () => Promise<Picture>][] = [
    ['drawing', async () => drawnPlan()],
    ...web
      .slice(0, 6)
      .map((file): [string, () => Promise<Picture>] => [basename(file), () => large(file)]),
    ...['look15-a.tif', 'look15-b.tif'].map((file): [string, () => Promise<Picture>] => [
      file,
      () => large(join(inputs.files, 'match', file)),
    ]),
    ...['look12-a.dng', 'look13-a.dng', 'look14-a.dng'].map(
      (file): [string, () => Promise<Picture>] => [
        file,
        async () =>
          large((await convert(join(inputs.files, 'match', file), { format: 'png' })).bytes),
      ],
    ),
    ...(
      [
        ['usgs-b10', 9],
        ['usgs-b1500', 20],
        ['nist-fips-81-scan', 12],
      ] as const
    ).map(([book, page]): [string, () => Promise<Picture>] => [
      `${book} page ${page}`,
      async () =>
        large(
          (await convert(join(inputs.files, 'pdf', `${book}.pdf`), { page, format: 'png' })).bytes,
        ),
    ]),
  ]
  return list.map(([name, load]) => ({
    id: `view/${name}`,
    cost: 11,
    run: async () => looked(name, isHeld(name.replace(/ page.*|-[ab]\..*/, '')), await load()),
  }))
}
