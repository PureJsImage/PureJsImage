import type { PdfPages } from 'purejsimage/pdf-pages'

export interface Area {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

type Lines = Awaited<ReturnType<PdfPages['text']>>['lines']

/** Where the words stand on the page, and the line that holds them. */
export interface Place {
  readonly box: Area
  readonly line: string
}

/** Letters that look alike become one, in the words of the file and in what is searched. */
const plain = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/[\u2010-\u2015\u2212]/gu, '-')
    .replace(/[\u2018\u2019]/gu, "'")
    .replace(/[\u201C\u201D]/gu, '"')
    .toLowerCase()

/**
 * Words with any spacing, also over a hyphen at the end of a line. `3.4` does not match in `13.4`,
 * `3.41` or `-` signs that belong to a word, because a part of another number would be a wrong answer.
 */
export function wordsPattern(find: string) {
  const letters = [...plain(find).replace(/\s+/gu, ' ').trim()]
  let source = ''
  for (const [i, letter] of letters.entries()) {
    const before = letters[i - 1] ?? ''
    if (/\p{L}/u.test(letter) && /\p{L}/u.test(before)) source += '(?:- )?'
    else if (
      /\d/u.test(letter) !== /\d/u.test(before) &&
      before &&
      letter !== ' ' &&
      before !== ' '
    )
      source += ' ?'
    source += letter === ' ' ? ' ?' : letter.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&')
  }
  const start = /^\d/u.test(source) ? '(?<!\\d|\\d[.,])' : ''
  const end = /\d$/u.test(source) ? '(?!\\d|[.,]\\d)' : ''
  return new RegExp(start + source + end, 'gu')
}

export function placesIn(lines: Lines, pattern: RegExp): Place[] {
  const words = lines.flatMap((line) => line.map((word) => ({ word, line })))
  const starts: number[] = []
  let text = ''
  for (const { word } of words) {
    if (text) text += ' '
    starts.push(text.length)
    text += plain(word[0])
  }
  const places: Place[] = []
  let at = 0
  for (const match of text.matchAll(pattern)) {
    if (!match[0]) break
    while ((starts[at + 1] ?? Number.POSITIVE_INFINITY) <= match.index) at++
    let end = at
    while ((starts[end + 1] ?? Number.POSITIVE_INFINITY) < match.index + match[0].length) end++
    const hit = words.slice(at, end + 1)
    const left = Math.min(...hit.map(({ word: [, x] }) => x))
    const top = Math.min(...hit.map(({ word: [, , y] }) => y))
    places.push({
      box: {
        x: left,
        y: top,
        width: Math.max(...hit.map(({ word: [, x, , width] }) => x + width)) - left,
        height: Math.max(...hit.map(({ word: [, , y, , height] }) => y + height)) - top,
      },
      line: [...new Set(hit.map(({ line }) => line))]
        .map((line) => line.map(([part]) => part).join(' '))
        .join(' '),
    })
  }
  return places
}
