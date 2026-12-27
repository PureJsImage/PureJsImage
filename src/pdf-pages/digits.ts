import { type Gray, numberParts, type Piece, startsLate } from './marks.ts'
import { type CheckedWord, type ReadWord, sure } from './page-reader.ts'

type Parts = Exclude<ReturnType<typeof numberParts>, boolean>
interface Sample {
  readonly digit: number
  readonly height: number
  readonly aspect: number
  readonly weight: number
  readonly ink: Uint8Array
}

const across = 8
const down = 10
const cells = across * down

/** Four samples per square. Keep the width relative to the line separately. */
function sample(
  gray: Gray,
  word: ReadWord,
  parts: Parts,
  piece: Piece,
  digit: number,
  weight: number,
): Sample {
  const { least, most, light } = parts
  const width = piece.right - piece.left
  const height = piece.bottom - piece.top
  const x = Math.floor(word.x) + piece.left
  const y = Math.floor(word.y) + piece.top
  const step = width / (2 * across)
  const scale = (light ? 255 : -255) / (4 * (most - least))
  const paper = 4 * (light ? least : most)
  const ink = new Uint8Array(cells)
  const { data } = gray
  for (let row = 0, i = 0; row < down; row++) {
    const a = (y + Math.floor(((row + 0.25) * height) / down)) * gray.width + x
    const b = (y + Math.floor(((row + 0.75) * height) / down)) * gray.width + x
    for (let col = 0; col < across; col++) {
      const u = Math.floor((2 * col + 0.5) * step)
      const v = Math.floor((2 * col + 1.5) * step)
      const sum =
        Number(data[a + u]) + Number(data[b + u]) + Number(data[a + v]) + Number(data[b + v])
      ink[i++] = (sum - paper) * scale
    }
  }
  return { digit, height, weight, aspect: width / height, ink }
}

type Groups = Sample[][]
const groups = (): Groups => Array.from({ length: 10 }, () => [])

/** A page and the rest of the file each keep at most 24 examples per digit. */
function add(group: Groups, one: Sample) {
  const examples = group[one.digit]
  if (examples && examples.length < 24) examples.push(one)
}

function distance(a: Sample, b: Sample, limit: number) {
  let sum = Math.abs(a.aspect - b.aspect) * 100 * cells
  for (let i = 0; i < cells; i++) {
    sum += Math.abs(Number(a.ink[i]) - Number(b.ink[i]))
    if (sum >= limit) break
  }
  return sum
}

/** One misreading can repeat. Compare the third closest in both groups. */
function thirdDistance(one: Sample, examples: readonly Sample[]) {
  let first = Infinity,
    second = Infinity,
    third = Infinity
  for (const next of examples) {
    if (
      next === one ||
      Math.abs(next.height - one.height) > 0.12 * one.height ||
      Math.max(next.weight, one.weight) > 1.55 * Math.min(next.weight, one.weight)
    )
      continue
    const d = distance(one, next, third)
    if (d < first) {
      third = second
      second = first
      first = d
    } else if (d < second) {
      third = second
      second = d
    } else if (d < third) third = d
  }
  return third
}

function looksLike(one: Sample, page: Groups, previous: Groups) {
  let own = Infinity,
    other = Infinity,
    best = -1
  let local = false
  for (let digit = 0; digit < 10; digit++) {
    const here = thirdDistance(one, page[digit] ?? [])
    const fit = here === Infinity ? thirdDistance(one, previous[digit] ?? []) : here
    if (digit === one.digit) {
      if (fit === Infinity) return
      own = fit
    } else if (fit < other) {
      other = fit
      best = digit
      local = here !== Infinity
    }
  }
  // Of 17,861 right readings, four more got a warning at 40, 65% and 12.
  // These limits caught 23 wrong numbers instead of 25 and added no false digit warnings.
  if (other < 25 * cells && other < 0.5 * own && own - other > 18 * cells) return { best, local }
}

/** The key is the open PDF or TIFF. The same reader can serve several files. */
const files = new WeakMap<object, Groups>()

const doubtful = 0.5
const mostDigits = 4096

/** Skip joined and broken digits. A small sign or point does not count as a digit. */
function separate({ digits, base, height }: Parts) {
  return digits.every(
    (p) =>
      Math.abs(p.bottom - base) <= 0.16 * height &&
      p.bottom - p.top >= 0.84 * height &&
      p.right - p.left <= 0.96 * height &&
      p.area >= 0.07 * height * height,
  )
}

/** Only report a count when each piece is about one digit wide and there are no loose ends. */
function clearCount(parts: Parts, text: string, count: number) {
  const { digits, height, other } = parts
  return (
    height >= 11 &&
    other <= text.length - count &&
    !text.startsWith('+') &&
    digits.every((p, i) => {
      const before = digits[i - 1]
      // A faint zero can break into two tall halves with very close centers.
      if (before && p.left + p.right - before.left - before.right < 0.92 * height) return false
      return p.right - p.left >= 0.24 * height && p.right - p.left <= 0.82 * height
    })
  )
}

/** Work only on upright reader boxes. Keep neither pages nor word boxes between calls. */
export function checkNumbers(gray: Gray, words: readonly ReadWord[], file: object) {
  const page = groups()
  const previous = files.get(file) ?? groups()
  const budget = { pixels: 4 * gray.width * gray.height }
  const samples: { index: number; one: Sample }[] = []
  const checked: CheckedWord[] = words.slice()
  let left = mostDigits
  for (const [index, word] of words.entries()) {
    const parts = numberParts(gray, word)
    if (!parts || startsLate(gray, word, words[index - 1], budget)) {
      checked[index] = { ...word, confidence: Math.min(doubtful, word.confidence ?? doubtful) }
      continue
    }
    if (
      parts === true ||
      (word.confidence ?? 1) < sure ||
      word.text.length > 40 ||
      !/^[+−-]?[\d.,]+$/u.test(word.text) ||
      left < parts.digits.length ||
      !separate(parts)
    )
      continue
    const { digits, height } = parts
    left -= digits.length
    const text = word.text.replace(/\D/gu, '')
    if (digits.length !== text.length) {
      if (clearCount(parts, word.text, text.length))
        checked[index] = {
          ...word,
          confidence: doubtful,
          shapeWarning: `The number of digits in "${word.text}" does not match the picture.`,
        }
      continue
    }
    // Ink per digit separates heavy headings from body text of the same height.
    const weight = digits.reduce((sum, p) => sum + p.area, 0) / (digits.length * height * height)
    for (const [i, piece] of digits.entries()) {
      const one = sample(gray, word, parts, piece, Number(text[i]), weight)
      add(page, one)
      samples.push({ index, one })
    }
  }
  for (const { index, one } of samples) {
    const word = checked[index]
    if (!word || word.shapeWarning) continue
    const match = looksLike(one, page, previous)
    if (match)
      checked[index] = {
        ...word,
        confidence: doubtful,
        shapeWarning: `The "${one.digit}" in "${word.text}" looks like a "${match.best}" elsewhere ${match.local ? 'on this page' : 'in this file'}.`,
      }
  }
  for (const { index, one } of samples) if (!checked[index]?.shapeWarning) add(previous, one)
  files.set(file, previous)
  return checked
}
