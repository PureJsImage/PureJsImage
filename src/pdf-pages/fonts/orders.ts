import { mac, sids, standard, unicode } from './names.ts'

/** Which letter a glyph number or a character code stands for. */
export type Order = (n: number) => string | undefined
export interface Family {
  /** The printable ASCII letters. */
  readonly letters: Order
  /** The first and last number of these letters. */
  readonly from: number
  readonly to: number
  /** Signs and accents follow in more than one order. */
  readonly signs: readonly Order[]
}

const ascii =
  (shift: number): Order =>
  (n) =>
    n + shift > 32 && n + shift < 127 ? String.fromCharCode(n + shift) : undefined
const macLetter = (code: number) => unicode(mac[code] ?? '')
// Arial and Times New Roman have no glyphs for two Mac codes.
export const arial: Order = (n) =>
  n < 224 ? macLetter(n + (n < 172 ? 30 : n < 209 ? 31 : 32)) : 'ŁłŠšŽž¦ÐðÝýÞþ−×¹²³½¼¾'[n - 224]
const macintosh: Order = (n) => macLetter(n + 30)
const latin: Order = (n) => (n < 194 ? String.fromCharCode(n + 62) : undefined)

// Calibri puts the accented letters between the others. The digits start at 1004.
const calibriIds = [
  4, 17, 18, 24, 28, 38, 39, 44, 47, 58, 60, 62, 68, 69, 75, 87, 89, 90, 94, 100, 104, 115, 116,
  121, 122, 127, 258, 271, 272, 282, 286, 296, 336, 346, 349, 361, 364, 367, 373, 374, 381, 393,
  395, 396, 400, 410, 437, 448, 449, 454, 455, 460, 302, 327, 842, 845, 853, 854, 855, 856, 857,
  858, 859, 862, 863, 876, 878, 880, 882, 884, 886, 890, 891, 892, 894, 895, 896, 897, 898, 899,
  910, 913, 914, 916, 917, 918, 919, 920, 923, 926, 928, 929, 931, 934, 936, 938, 940, 951, 1081,
  1085, 1087, 1088, 1089, 1092, 1093, 1094,
]
const calibriLetters =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyzﬁﬂ!?,;:.…‘’“”/|\\-–—_•·()[]{}*§¶^~\'"&@©®™°€$¢£#%+×÷=<>±'
const calibri: Order = (n) =>
  n > 1003 && n < 1014 ? String(n - 1004) : calibriLetters[calibriIds.indexOf(n)]
const coded: Order = (n) => unicode(standard[n] ?? '')
// TeX fonts put a few signs in the place of others.
const tex: Order = (n) => {
  const i = [12, 13, 34, 39, 60, 62, 92, 96, 123, 124].indexOf(n)
  return i < 0 ? ascii(0)(n) : 'ﬁﬂ”’¡¿“‘–—'[i]
}

/** Orders that fonts keep when a program copies only some of their glyphs. */
export const families: readonly Family[] = [
  // Microsoft TrueType fonts and their relatives. The space is glyph 3.
  { letters: ascii(29), from: 4, to: 97, signs: [arial, macintosh, latin] },
  // Adobe fonts and the Adobe character collections. The space is glyph 1.
  { letters: ascii(31), from: 2, to: 95, signs: [(n) => unicode(sids[n] ?? '')] },
  { letters: coded, from: 33, to: 126, signs: [coded] },
  { letters: tex, from: 33, to: 126, signs: [tex] },
  { letters: calibri, from: 4, to: 1094, signs: [calibri] },
]
/** Any other place where the whole of ASCII can start. Some old programs count backwards. */
export const shifted: readonly Family[] = [
  ...Array.from({ length: 150 }, (_, i) => ({
    letters: ascii(i - 60),
    from: 93 - i,
    to: 186 - i,
    signs: [],
  })),
  { letters: (n) => ascii(288 - 2 * n)(n), from: 162, to: 255, signs: [] },
]
export const highest = 1400
/** Capital letters, small letters or digits in a row, anywhere in the font. */
export const alphabets: readonly (readonly Family[])[] = [
  [65, 90],
  [97, 122],
  [48, 57],
].map(([first = 0, last = 0]) =>
  Array.from({ length: highest }, (_, i) => ({
    letters: (n: number) =>
      n > i && n < i + 2 + last - first ? String.fromCharCode(first + n - i - 1) : undefined,
    from: i + 1,
    to: i + 1 + last - first,
    signs: [],
  })),
)
