import { ImageError } from '../errors.ts'
import type { CheckedWord, PageToRead } from './page-reader.ts'

/** Only the local reader can attach a warning. Ignore extra fields from outside. */
export const readerWarnings = new WeakMap<object, string>()

/** More than the densest newspaper page has. */
const mostWords = 100_000
const mostLetters = 200_000
const mostInWord = 1000
const mostName = 100
/** Words stand beside each other, so together they cover less than a page. Turned ones need more. */
const mostCover = 4

type Picture = Pick<PageToRead, 'page' | 'width' | 'height'>

const kindOf = (value: unknown) =>
  value === null ? 'null' : Array.isArray(value) ? 'a list' : `${typeof value}`

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null

/** An error that says what the function of the application did, and what to do next. */
export const readerError = (page: number, message: string, cause?: unknown) =>
  new ImageError(
    'WORDS_FAILED',
    `The function in "words" ${message.replace('PAGE', `page ${page}`)}`,
    cause === undefined ? undefined : { cause },
  )

/**
 * Check what the function gave for a page. Everything in it is from outside. Each field is read
 * once, so that it cannot change after its check.
 */
export function checkWords(
  answer: unknown,
  { page, width, height }: Picture,
): { readonly by: string; readonly words: readonly CheckedWord[] } {
  const wrong = (message: string) => readerError(page, message)
  const shape = 'Return { by: "tesseract 5.5.0", words: [{ text, x, y, width, height }] }.'
  if (!isObject(answer)) throw wrong(`returned ${kindOf(answer)} for PAGE. ${shape}`)
  const { by, words } = answer
  if (
    typeof by !== 'string' ||
    !by.trim() ||
    by.length > mostName ||
    /[\p{C}\p{Zl}\p{Zp}]/u.test(by)
  )
    throw wrong(
      `did not say who read PAGE. Set "by" to a name of 1 to ${mostName} letters, such as "tesseract 5.5.0".`,
    )
  if (!Array.isArray(words)) throw wrong(`returned ${kindOf(words)} in "words" for PAGE. ${shape}`)
  const list: readonly unknown[] = words
  const count = list.length
  if (!(count <= mostWords))
    throw wrong(`returned ${count} words for PAGE. Return at most ${mostWords}.`)
  const checked: CheckedWord[] = []
  let letters = 0
  let cover = 0
  for (let i = 0; i < count; i++) {
    const word = list[i]
    const bad = (message: string) => wrong(`returned a wrong word ${i + 1} for PAGE: ${message}`)
    if (!isObject(word)) throw bad(`it is ${kindOf(word)}. ${shape}`)
    const { text: given, x, y, width: wide, height: high, confidence } = word
    if (typeof given !== 'string') throw bad(`"text" is ${kindOf(given)}. Give a text.`)
    const text = given
      .slice(0, mostInWord + 1)
      .replace(/\p{Cc}/gu, ' ')
      .trim()
    // Programs list lines and blocks as words without a text.
    if (!text) continue
    // One letter can stand for a phrase, and a space follows each word.
    const long = text.normalize('NFKC').length
    letters += long + 1
    const said = JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}...` : text)
    if (long > mostInWord)
      throw bad(`${said} is longer than ${mostInWord} letters. Give each word alone.`)
    if (letters > mostLetters)
      throw wrong(`returned more than ${mostLetters} letters for PAGE. Return the words once.`)
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      typeof wide !== 'number' ||
      typeof high !== 'number' ||
      !Number.isFinite(x + y + wide + high) ||
      wide <= 0 ||
      high <= 0
    ) {
      const box = Object.entries({ x, y, width: wide, height: high })
        .map(([name, side]) => `${name} ${typeof side === 'number' ? side : kindOf(side)}`)
        .join(', ')
      throw bad(`${said} has ${box}. Give numbers, with a width and a height above 0.`)
    }
    const left = Math.max(0, x)
    const top = Math.max(0, y)
    const inside = {
      width: Math.min(width, x + wide) - left,
      height: Math.min(height, y + high) - top,
    }
    // Half of a letter can be cut off at an edge.
    if (inside.width < wide / 2 || inside.height < high / 2)
      throw bad(
        `${said} at ${x}, ${y} with ${wide} x ${high} is outside of the picture, which has ${width} x ${height} pixels. Give the box in pixels of this picture.`,
      )
    if (
      confidence !== undefined &&
      confidence !== null &&
      !(typeof confidence === 'number' && confidence >= 0 && confidence <= 1)
    )
      throw bad(
        `${said} has the confidence ${typeof confidence === 'number' ? confidence : kindOf(confidence)}. Give a number from 0 to 1, or leave it out.`,
      )
    cover += (inside.width * inside.height) / (width * height)
    if (cover > mostCover)
      throw wrong(
        `gave boxes for PAGE that cover the picture more than ${mostCover} times. Give each word the box of its own letters.`,
      )
    const shapeWarning = readerWarnings.get(word)
    checked.push({
      text,
      x: left,
      y: top,
      ...inside,
      ...(typeof confidence === 'number' ? { confidence } : {}),
      ...(shapeWarning && { shapeWarning, confidence: Math.min(0.5, confidence ?? 1) }),
    })
  }
  const most = checked.reduce((far, { x, width }) => Math.max(far, x + width), 0)
  if (checked.length && most <= 1 && width > 1)
    throw wrong(
      `gave places from 0 to 1 for PAGE. Multiply them by the width and the height of the picture, ${width} x ${height}.`,
    )
  return { by: by.trim(), words: checked }
}
