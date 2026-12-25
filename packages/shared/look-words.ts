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
  /** A sign or another number stands next to the number, so it can say something else. */
  readonly joined: boolean
}

/** `-23`, `< 23`, `12:23`, `12-23` and `1 230` with a narrow space. */
const joinedBefore = /(?:[-+<>≤≥~≈±] ?|\d[-:/*×⋅])$/u
const joinedAfter = /^[-:/*×⋅]\d/u

/** Letters that look alike become one, in the words of the file and in what is searched. */
const plain = (text: string) =>
  text
    // A footnote mark or an exponent is not one more digit.
    .replace(/(?<=\d)(?=[\u00b2\u00b3\u00b9\u2070-\u2079])/gu, '^')
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/[\u2010-\u2015\u2212]/gu, '-')
    .replace(/[\u2018\u2019]/gu, "'")
    .replace(/[\u201C\u201D]/gu, '"')
    .toLowerCase()

/**
 * Words with any spacing, also over a hyphen at the end of a line. A part of another number would be a
 * wrong answer, so `3.4` does not match in `13.4`, `3.41` or `1'003.4`, and `38` not in `-.38`. The
 * point of `No.38` belongs to the text.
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
  const start = /^\d/u.test(source)
    ? "(?<!\\d|\\d[.,'·^]|(?:^|[^\\p{L}.)\\]])[.,])"
    : /^[.,]\d/u.test(letters.join(''))
      ? '(?<!\\d)'
      : ''
  const end = /\d$/u.test(source) ? "(?!\\d|[.,'·^]\\d)" : ''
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
  /** A group of three digits in the next word, closer than two columns. */
  const isGroup = (index: number) => {
    const [a, b] = [words[index]?.word, words[index + 1]?.word]
    return (
      !!a &&
      !!b &&
      words[index]?.line === words[index + 1]?.line &&
      /(?<!\d)\d{1,3}$/u.test(plain(a[0])) &&
      /^\d{3}(?!\d)/u.test(plain(b[0])) &&
      b[1] - a[1] - a[3] < 0.35 * Math.max(a[4], b[4])
    )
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
    const [from, to] = [match.index, match.index + match[0].length]
    places.push({
      joined:
        (/^[.,]?\d/u.test(match[0]) &&
          (joinedBefore.test(text.slice(Math.max(0, from - 2), from)) ||
            (starts[at] === from && isGroup(at - 1)))) ||
        (/\d$/u.test(match[0]) &&
          (joinedAfter.test(text.slice(to, to + 2)) ||
            (starts[end + 1] === to + 1 && isGroup(end)))),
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
