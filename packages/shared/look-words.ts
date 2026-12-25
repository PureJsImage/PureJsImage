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
  /** A sign, brackets, another number or another unit stands there, so it can say something else. */
  readonly joined: boolean
}

/** `-23`, `< 23`, `-$23`, `12:23`, `12-23`, `12_23` and `12...23`. */
const joinedBefore = /(?:[-+<>≤≥~≈±] ?(?:\p{Sc} ?)?|\d(?:[-:/*×⋅_\u301c]|\.{2,3}))$/u
/** `23:12`, `23 × 10³` and `23 E+03`. */
const joinedAfter = /^(?:[-:/*×⋅]\d| ?[x×*⋅] ?10| e[-+]?\d)/u
/** `23~45`, `23...45`, `23 - 45` and `23 1/2`, without the spaces. */
const goesOn = /^(?:[-~_\u301c]|\.{2,3})\d|^\d[/\u2044]\d{1,2}(?![\d/])/u
/** `5 m` in `5 m/s`. */
const measure = /\d ?\p{L}{1,4}$/u
const longerUnit = /^[/·⋅]\p{L}/u
/** The 5 of `$5M` is not 5 dollars. */
const money = /\p{Sc} ?$/u
const thousands = /^(?:k|mm?|bn?|tn?)(?![\p{L}\d])/u
/** Accounts write a loss as `(23)`, `($23)` or `$(23)`. A year in brackets is only a year. */
const opens = /(?:^|[\s\p{Sc}])\((?:\p{Sc} ?)?$/u
const closes = /^ ?\)/u
const year = /^(?:19|20)\d\d$/u

/** Units that are other ones in another case: `mW` and `MW`, `Pa` and `pA`, `Mb` and `MB`. */
const caseCounts = /^(?:[gsthbm]|pa|[mkgt]b|[mp](?:[wvasfhjngtm]|wh|va|hz|pa|bar|bps))$/u
const unitsIn = (text: string): readonly string[] =>
  text.normalize('NFKC').match(/(?<=\d ?)\p{L}{1,4}(?!\p{L})/gu) ?? []

function otherUnit(find: string, stored: string) {
  const units = unitsIn(stored)
  return unitsIn(find).some((unit) => {
    const lower = unit.toLowerCase()
    if (units.includes(unit) || !caseCounts.test(lower)) return false
    // Nobody writes `mhz` to say that it is not `MHz`.
    if (unit.length > 2 && (unit === lower || unit === unit.toUpperCase())) return false
    return units.some((other) => other.toLowerCase() === lower)
  })
}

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
 * wrong answer, so `3.4` does not match in `13.4`, `3.41`, `3.4e5` or `1'003.4`, `38` not in `-.38`,
 * and `-45` not in `23-45`. The point of `No.38` belongs to the text. `5 m` does not match in `5 mm`.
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
  const words = letters.join('')
  const start = /^\d/u.test(words)
    ? "(?<!\\d|\\d[.,'·^]|(?:^|[^\\p{L}.)\\]])[.,])"
    : /^[.,]\d/u.test(words)
      ? '(?<![\\p{L}\\d.,])'
      : /^[-+] ?[.,]?\d/u.test(words)
        ? '(?<![\\p{L}\\d]|\\d (?=[-+] ))'
        : ''
  const end = /\d$/u.test(words)
    ? "(?!\\d|[.,'·^]\\d|e[-+]?\\d)"
    : /\d ?\p{L}+$/u.test(words)
      ? '(?![\\p{L}\\d])'
      : ''
  return new RegExp(start + source + end, 'gu')
}

/** `pattern` is the one of `find`. */
export function placesIn(lines: Lines, find: string, pattern: RegExp): Place[] {
  const words = lines.flatMap((line) => line.map((word) => ({ word, line })))
  const starts: number[] = []
  let text = ''
  for (const { word } of words) {
    if (text) text += ' '
    starts.push(text.length)
    text += plain(word[0])
  }
  /** Whether the next word is closer than two columns. */
  const isClose = (index: number) => {
    const [a, b] = [words[index]?.word, words[index + 1]?.word]
    return (
      !!a &&
      !!b &&
      words[index]?.line === words[index + 1]?.line &&
      b[1] - a[1] - a[3] < 0.35 * Math.max(a[4], b[4])
    )
  }
  const spelled = (index: number) => plain(words[index]?.word[0] ?? '')
  /** A group of three digits in the next word. */
  const isGroup = (index: number) =>
    isClose(index) &&
    /(?<!\d)\d{1,3}$/u.test(spelled(index)) &&
    /^\d{3}(?!\d)/u.test(spelled(index + 1))
  /** What stands behind a place, with up to two close words and no spaces. */
  const behind = (index: number, to: number) => {
    let tail = spelled(index).slice(to - (starts[index] ?? 0))
    for (let i = index; i < index + 2 && isClose(i); i++) tail += spelled(i + 1)
    return tail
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
    const before = text.slice(Math.max(0, from - 4), from)
    const after = text.slice(to, to + 6)
    const tail = behind(end, to)
    places.push({
      joined:
        (/^(?:\p{Sc} ?)?[.,]?\d/u.test(match[0]) &&
          (joinedBefore.test(before) ||
            (opens.test(before) && closes.test(after) && !year.test(match[0])) ||
            (starts[at] === from && isGroup(at - 1)))) ||
        (/\d$/u.test(match[0]) &&
          (joinedAfter.test(after) ||
            goesOn.test(tail) ||
            (money.test(before) && thousands.test(tail)) ||
            (starts[end + 1] === to + 1 && isGroup(end)))) ||
        (measure.test(match[0]) && longerUnit.test(tail)) ||
        otherUnit(find, hit.map(({ word: [word] }) => word).join(' ')),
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
