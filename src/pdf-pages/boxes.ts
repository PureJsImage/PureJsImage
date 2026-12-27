import { throwIfAborted } from '../abort.ts'
import { type Rgb, readRgb } from '../cite/pixels.ts'
import { ImageError } from '../errors.ts'
import type { DrawnPage } from '../picture.ts'
import type { Area } from '../readers/pdf/pixels.ts'
import type { DrawOptions } from './index.ts'
import type { Square } from './squares.ts'
import type { Letter } from './words.ts'

interface Candidate extends Square {
  /** The word that the box belongs to, after it or before it. */
  readonly label: Letter | undefined
  /** The nearest word on the same line. */
  readonly near: Letter
  readonly isFirst: boolean
  readonly inside: readonly Letter[]
}
type State = 'chosen' | 'empty' | 'unsure'

/** Signs that people and programs put in a box. */
const isSign = (text: string) => /^[xX×✓✔✗✘✕✖☑☒☐√■●•▪◆◼★✦]$/u.test(text)
const middle = ({ top, bottom }: Pick<Square, 'top' | 'bottom'>) => (top + bottom) / 2
const sideOf = ({ left, top, right, bottom }: Square) => Math.max(right - left, bottom - top)

/** Two shapes at one place, such as a border and its fill, or a field on a printed box. */
function merged(boxes: readonly Square[]) {
  const kept: Square[] = []
  const cells = new Map<string, Square[]>()
  // Fields come first, because they know their state.
  const sorted = boxes.toSorted(
    (a, b) =>
      Number(b.chosen !== undefined) - Number(a.chosen !== undefined) || sideOf(b) - sideOf(a),
  )
  for (const box of sorted) {
    const [x, y] = [(box.left + box.right) / 2, middle(box)]
    const [column, row] = [Math.floor(x / 16), Math.floor(y / 16)]
    let isKnown = false
    for (let j = row - 3; j <= row + 3 && !isKnown; j++)
      for (let i = column - 3; i <= column + 3 && !isKnown; i++)
        isKnown = !!cells
          .get(`${i} ${j}`)
          ?.some((one) => x > one.left && x < one.right && y > one.top && y < one.bottom)
    if (isKnown) continue
    kept.push(box)
    const cell = cells.get(`${column} ${row}`)
    if (cell) cell.push(box)
    else cells.set(`${column} ${row}`, [box])
  }
  return kept
}

const isLike = (a: Square, b: Square) => Math.abs(sideOf(a) - sideOf(b)) < 0.12 * sideOf(a)
/** In the same row or column. */
const isBeside = (a: Square, b: Square) =>
  Math.abs(a.left - b.left) < 2 || Math.abs(middle(a) - middle(b)) < 2
/** A pattern has the next shape close beside this one. */
const isPacked = (a: Square, b: Square) =>
  Math.abs(middle(a) - middle(b)) < 2 && Math.abs(a.left - b.left) < 2 * sideOf(a)

/** Boxes that stand on a line of words, where a check box of a form can be. */
function candidates(boxes: readonly Square[], letters: readonly Letter[]): Candidate[] {
  const upright = letters
    .filter((a) => a.dx === 1 && a.text.trim())
    .sort((a, b) => middle(a) - middle(b))
  const result: Candidate[] = []
  for (const box of merged(boxes)) {
    const side = sideOf(box)
    const at = middle(box)
    let [low, high] = [0, upright.length]
    while (low < high) {
      const mid = (low + high) >> 1
      if (middle(upright[mid] ?? box) < at - 0.6 * side) low = mid + 1
      else high = mid
    }
    const inside: Letter[] = []
    let before: Letter | undefined
    let after: Letter | undefined
    for (let i = low; i < upright.length; i++) {
      const one = upright[i]
      if (!one || middle(one) > at + 0.6 * side) break
      if (one.size > 2 * side || one.size < 0.6 * side) continue
      const x = (one.left + one.right) / 2
      if (x > box.left && x < box.right) inside.push(one)
      else if (x <= box.left && (!before || one.right > before.right)) before = one
      else if (x >= box.right && (!after || one.left < after.left)) after = one
    }
    if (box.chosen === undefined && inside.some(({ text }) => !isSign(text))) continue
    const gapAfter = after ? after.left - box.right : Infinity
    const gapBefore = before ? box.left - before.right : Infinity
    const near = gapAfter <= gapBefore ? after : before
    if (!near) continue
    const isClose = (gap: number) => gap < 2.5 * Math.max(side, near.size)
    result.push({
      ...box,
      label: isClose(gapAfter) ? after : isClose(gapBefore) ? before : undefined,
      near,
      isFirst: gapBefore > 1.5 * side && gapAfter < 1.5 * side,
      inside,
    })
  }
  // A box without a word is one of several. Round ones are options, with a word for each of them.
  return result.filter((box) => {
    if (box.chosen !== undefined || (box.label && !box.isRound)) return true
    if (!box.label && box.isRound) return false
    const beside = result.filter((one) => one !== box && isLike(one, box) && isBeside(one, box))
    return beside.length > 0 && (box.label || !beside.some((one) => isPacked(one, box)))
  })
}

/** The shade that this share of the pixels does not pass. */
const lightest = (values: readonly number[], part: number) =>
  values.toSorted((a, b) => a - b)[Math.floor(part * values.length)] ?? 255
/** A step between two shades that a person sees, such as light gray on white. */
const step = 32
/** Ink of a sign. The soft edge of a border has less. */
const strong = 48

/** The lightness of the pixels of a drawing. `scale` is the number of them for one of the grid. */
function shades({ data, width, height }: Rgb) {
  return (u: number, v: number) => {
    const [x, y] = [Math.floor(u), Math.floor(v)]
    // There is paper around a page.
    if (x < 0 || y < 0 || x >= width || y >= height) return 255
    const i = 3 * (y * width + x)
    return (77 * (data[i] ?? 0) + 150 * (data[i + 1] ?? 0) + 29 * (data[i + 2] ?? 0)) >> 8
  }
}

/** Of 16 places, the share that has something. */
function share(hit: (t: number) => boolean) {
  let count = 0
  for (let i = 0; i < 16; i++) if (hit((i + 0.5) / 16)) count++
  return count / 16
}

/** Whether the inside of a box has a cross or a tick. Pictograms stand in boxes too. */
function hasMark(isInk: (x: number, y: number) => boolean) {
  const cross = (t: number) => isInk(t, t) && isInk(1 - t, t)
  // A crossed circle is a warning, so nothing may stand between the arms.
  const between = (t: number) => isInk(0.5, 0.25 * t) || isInk(0.25 * t, 0.5)
  if (share(cross) >= 0.8 && !share(between)) return true
  // A tick goes down from the left and up to the right, and two corners stay empty.
  let [low, high, lowAt, highAt] = [-1, 2, 0, 0]
  for (let j = 0; j < 16; j++)
    for (let i = 0; i < 16; i++) {
      const [x, y] = [(i + 0.5) / 16, (j + 0.5) / 16]
      if (!isInk(x, y)) continue
      if ((x < 0.35 && y < 0.25) || (x > 0.75 && y > 0.7)) return false
      if (y > low) [low, lowAt] = [y, x]
      if (y < high) [high, highAt] = [y, x]
    }
  const isLeft = (y: number) => share((t) => isInk(t * (lowAt - 0.05), y)) > 0
  return low - high > 0.4 && lowAt > 0.15 && lowAt < 0.7 && highAt > lowAt && isLeft(low - 0.25)
}

/** What the drawing shows at a box. `ink` is the share of its inside that a sign covers. */
function lookAt(
  at: (u: number, v: number) => number,
  { left, top, right, bottom, isRound }: Square,
) {
  const nothing = { shape: undefined, ink: 0, isMarked: false, isApart: false }
  const [width, height] = [right - left, bottom - top]
  const side = Math.max(width, height)
  const inset = Math.max(1.6, 0.2 * side)
  const inner: number[] = []
  const round: number[] = []
  for (let v = Math.ceil(top + inset); v < bottom - inset; v++)
    for (let u = Math.ceil(left + inset); u < right - inset; u++) {
      inner.push(at(u, v))
      const away = Math.hypot(u + 0.5 - (left + right) / 2, v + 0.5 - (top + bottom) / 2)
      if (away < 0.3 * side) round.push(at(u, v))
    }
  if (inner.length < 9) return nothing
  // The label stands on the right, so that side does not count.
  const away = Math.max(2.5, 0.22 * side)
  const beside = [
    (t: number) => at(left - away, top + t * height),
    (t: number) => at(left + t * width, top - away),
    (t: number) => at(left + t * width, bottom + away),
  ]
  const outer = beside.flatMap((shade) =>
    Array.from({ length: 12 }, (_, i) => shade((i + 0.5) / 12)),
  )
  const around = lightest(outer, 0.8)
  // The line of a cell can lie there. Anything else makes it a part of a drawing.
  const isBusy = (shade: (t: number) => number) => {
    const dark = share((t) => shade(t) < around - strong)
    return dark > 0.2 && dark < 0.85
  }
  const busy = beside.filter(isBusy).length
  if (busy > 1) return nothing
  /** The shade at this share of the way from the middle to the border, once around. */
  const turned = (t: number, part: number) => {
    const angle = 2 * Math.PI * t
    const u = (left + right + part * width * Math.cos(angle)) / 2
    return at(u, (top + bottom + part * height * Math.sin(angle)) / 2)
  }
  // The dot of a chosen option can cover nearly all of the inside. Paper goes around it.
  const fill = lightest(round, 0.5)
  const hasDot = share((t) => [0.7, 0.75, 0.8].some((part) => turned(t, part) > fill + step)) >= 0.9
  // Paper is most of an empty box, and at least a tenth of one with a sign.
  const paper = hasDot ? around : lightest(inner, 0.9)
  const inkOf = (shades: readonly number[]) =>
    shades.filter((shade) => shade < paper - strong).length / Math.max(1, shades.length)
  const inside = (u: number, v: number) =>
    at(left + inset + u * (width - 2 * inset), top + inset + v * (height - 2 * inset))
  // A fill goes to the border. A sign in an open box leaves paper there.
  const near = Math.max(1.5, 0.17 * side)
  const isFilled = (u: number, v: number) => at(u, v) < around - step
  const inSide = (t: number) => 0.12 + 0.76 * t
  const filled =
    share((t) => isFilled(left + near, top + inSide(t) * height)) +
    share((t) => isFilled(right - near, top + inSide(t) * height)) +
    share((t) => isFilled(left + inSide(t) * width, top + near)) +
    share((t) => isFilled(left + inSide(t) * width, bottom - near))
  if (filled > 3.4 || paper < around - step) {
    // The corners around a round one are paper.
    const light = round.filter((shade) => shade > fill + strong).length / Math.max(1, round.length)
    const isLight = (u: number, v: number) => inside(u, v) > fill + strong
    return { shape: 'solid', ink: light, isMarked: hasMark(isLight), isApart: !busy } as const
  }
  /** Whether a line crosses the way from outside to inside. */
  const far = Math.max(1.5, 0.18 * side)
  const dark = Math.min(paper, around) - step
  const crossed = (u: number, v: number, du: number, dv: number, to = far) => {
    for (let d = -1.4; d <= to; d += 0.7) if (at(u + d * du, v + d * dv) < dark) return true
    return false
  }
  // A square has something in its corners, also when they are a little round.
  const half = Math.SQRT1_2
  const corners = [
    crossed(left, top, half, half, 0.14 * side),
    crossed(right, top, -half, half, 0.14 * side),
    crossed(left, bottom, half, -half, 0.14 * side),
    crossed(right, bottom, -half, -half, 0.14 * side),
  ].filter(Boolean).length
  // A small ring comes close to the corners of its bounds.
  if (
    !isRound &&
    corners > 2 &&
    share((t) => crossed(left, top + inSide(t) * height, 1, 0)) >= 0.9 &&
    share((t) => crossed(right, top + inSide(t) * height, -1, 0)) >= 0.9 &&
    share((t) => crossed(left + inSide(t) * width, top, 0, 1)) >= 0.9 &&
    share((t) => crossed(left + inSide(t) * width, bottom, 0, -1)) >= 0.9
  ) {
    // The lines of a table go on after the corner. The next box has a gap before it.
    const over = Math.max(3, 0.3 * side)
    const goesOn = (u: number, v: number, du: number, dv: number) => {
      for (let d = 1.5; d <= over; d += 0.7) {
        const [x, y] = [u + d * du, v + d * dv]
        if (Math.min(at(x - dv, y - du), at(x, y), at(x + dv, y + du)) >= around - step)
          return false
      }
      return true
    }
    let longer = 0
    for (const v of [top, bottom])
      for (const [u, du] of [
        [left, -1],
        [right, 1],
      ] as const) {
        if (goesOn(u, v, du, 0)) longer++
        if (goesOn(u, v, 0, v === top ? -1 : 1)) longer++
      }
    const isInk = (u: number, v: number) => inside(u, v) < paper - strong
    const isApart = !busy && !longer
    return longer > 2
      ? nothing
      : ({ shape: 'square', ink: inkOf(inner), isMarked: hasMark(isInk), isApart } as const)
  }
  const ring = share((t) => {
    const [du, dv] = [Math.cos(2 * Math.PI * t), Math.sin(2 * Math.PI * t)]
    return crossed((left + right + du * width) / 2, (top + bottom + dv * height) / 2, -du, -dv)
  })
  return ring >= 0.9
    ? ({ shape: 'circle', ink: inkOf(round), isMarked: false, isApart: !busy } as const)
    : nothing
}

/** A smaller ring, in pixels of the drawing, does not show the gap around its dot. */
const leastRing = 9
/** Below this share of ink a box is empty, and above the other it is chosen. */
const mostEmpty = 0.02
const leastChosen = 0.08

interface Drawing {
  readonly rgb: Rgb
  /** Pixels for each one of the grid, and the corner of the drawn part in them. */
  readonly scale: number
  readonly x: number
  readonly y: number
}

function readBoxes(found: readonly Candidate[], { rgb, scale, x, y }: Drawing) {
  const at = shades(rgb)
  const seen = found.map((box) => {
    const seen = lookAt(at, {
      ...box,
      left: box.left * scale - x,
      top: box.top * scale - y,
      right: box.right * scale - x,
      bottom: box.bottom * scale - y,
    })
    const { ink } = seen
    const state: State = ink <= mostEmpty ? 'empty' : ink >= leastChosen ? 'chosen' : 'unsure'
    return { box, ...seen, state }
  })
  const open = seen.filter(({ shape }) => shape === 'square' || shape === 'circle')
  const boxes: ReadBox[] = []
  let unsure = 0
  for (const { box, shape, state, isMarked, isApart } of seen) {
    if (box.chosen !== undefined) {
      const isShown = box.chosen ? state !== 'empty' || shape === 'solid' : state !== 'chosen'
      if (isShown) boxes.push({ ...box, isChosen: box.chosen })
      else unsure++
      continue
    }
    if (!shape) continue
    const isSmall = !!box.label && sideOf(box) * scale < leastRing
    const others = open.filter((one) => one.box !== box && isLike(one.box, box))
    const beside = others.filter((one) => isBeside(one.box, box))
    const [chosen, empty] = [
      beside.some((one) => one.state === 'chosen'),
      beside.some((one) => one.state === 'empty'),
    ]
    if (shape === 'solid') {
      // A filled box with a light sign, or without one. Alone it can be a bullet or an icon.
      if (empty && (box.isFirst || isMarked)) boxes.push({ ...box, isChosen: true })
      else if ((box.isFirst && isMarked) || (empty && isSmall)) unsure++
      continue
    }
    // The line of a cell can touch one box of a row or column, but not all of them.
    if (!isApart && !beside.some((one) => one.isApart)) continue
    // Without an empty one on the page, a picture in a box is a sign for a key or a warning.
    const hasEmpty = others.some((one) => one.shape === shape && one.state === 'empty')
    if (shape === 'square' && state === 'chosen' && !hasEmpty && !isMarked) continue
    // Circles are options when one of them is chosen. Else they can be bullets.
    if (shape === 'circle' && !(box.label && (state === 'chosen' ? empty : chosen))) {
      const isFilled = (one: (typeof seen)[number]) =>
        one.shape === 'solid' && isLike(one.box, box) && isBeside(one.box, box)
      if (isSmall && seen.some(isFilled)) unsure++
      continue
    }
    // Without a word it is a cell of a column of boxes.
    if (!box.label && (!beside.length || beside.some((one) => isPacked(one.box, box)))) continue
    if (state === 'unsure') unsure += Number(box.isFirst || hasEmpty)
    else boxes.push({ ...box, isChosen: state === 'chosen' })
  }
  return { boxes, unsure }
}
interface ReadBox extends Candidate {
  readonly isChosen: boolean
}

/** Pixels for each point that show a small sign. */
const enough = 1.3
const usual = 2
const mostPixels = 6e6

/**
 * Put a sign for each check box among the letters of a page. The result says how many shapes can be
 * boxes although the drawing does not say what they are.
 */
export async function addBoxes(
  letters: Letter[],
  squares: readonly Square[],
  { size, region, scale }: { size: readonly [number, number]; region: Area; scale: number },
  draw: (options: DrawOptions) => Promise<DrawnPage>,
  signal: AbortSignal | undefined,
) {
  const found = candidates(squares, letters)
  const labels = found.filter(({ label }) => label).length
  if (!found.length) return { unsure: 0 }
  const isWhole = region.width >= size[0] - 1 && region.height >= size[1] - 1
  let drawing: Drawing
  let drawn: DrawnPage | undefined
  try {
    if (isWhole && scale >= enough && scale <= 2 * usual) {
      if (region.width * region.height > mostPixels) return { unsure: labels }
      drawn = await draw({ width: region.width })
      drawing = {
        rgb: await readRgb(drawn, { ...region, x: 0, y: 0 }, signal),
        scale: 1,
        x: 0,
        y: 0,
      }
    } else {
      const width = Math.ceil((usual * size[0]) / scale)
      const times = width / size[0]
      const pad = 30
      const height = Math.ceil(size[1] * times - 1e-9)
      const x = Math.max(0, Math.floor(Math.min(...found.map((one) => one.left)) * times) - pad)
      const y = Math.max(0, Math.floor(Math.min(...found.map((one) => one.top)) * times) - pad)
      const right = Math.max(...found.map((one) => one.right)) * times + pad
      const bottom = Math.max(...found.map((one) => one.bottom)) * times + pad
      const part = {
        x,
        y,
        width: Math.min(width, Math.ceil(right)) - x,
        height: Math.min(height, Math.ceil(bottom)) - y,
      }
      if (part.width * part.height > mostPixels) return { unsure: labels }
      const own = await draw({ width, region: part })
      drawing = { rgb: await readRgb(own, { ...part, x: 0, y: 0 }, signal), scale: times, x, y }
    }
  } catch (error) {
    throwIfAborted(signal)
    if (!(error instanceof ImageError)) throw error
    return { unsure: labels }
  }
  const { boxes, unsure } = readBoxes(found, drawing)
  // A sign without a name can be a tick, and the empty boxes alone would tell the wrong thing.
  const isPartly = boxes.length > 0 && letters.some(({ text }) => text.startsWith('\ufffd'))
  if (boxes.length) {
    const gone = new Set(boxes.flatMap(({ inside }) => inside))
    let kept = 0
    for (const letter of letters) if (!gone.has(letter)) letters[kept++] = letter
    letters.length = kept
  }
  for (const { left, top, right, bottom, near, label, isChosen } of boxes) {
    const isBefore = label && label.left >= right
    const letter = {
      left,
      top,
      right,
      bottom,
      dx: 1,
      dy: 0,
      start: left,
      // A wide space before the label does not start a new column.
      end: isBefore ? Math.max(right, label.start - 0.3 * label.size) : right,
      base: near.base,
      size: near.size,
      raised: false,
      space: 0,
    }
    letters.push({ ...letter, text: ' ' }, { ...letter, text: isChosen ? '☒' : '☐' })
  }
  return { unsure: unsure + Number(isPartly), drawing: drawn && { drawn, rgb: drawing.rgb } }
}
