import { quoted } from './choose.ts'
import type { Asked, Read } from './fits.ts'
import type { NamedPlace } from './named-page.ts'
import { type Fit, fitOf } from './names.ts'

const listed = (texts: readonly string[]) => {
  const shown = texts.length > 5 ? [...texts.slice(0, 5).map(quoted), 'more'] : texts.map(quoted)
  const last = shown.pop() ?? ''
  return shown.length ? `${shown.join(', ')} and ${last}` : last
}
const nameOf = (names: readonly string[]) => quoted(names.join(' > '))

export const drawnOnly =
  'This cell has no words, and something is drawn in it, such as a check mark. Look at the picture.'
export const emptyCell = 'This cell is empty. The page has no words at this place.'
export const noValue = (text: string) =>
  `The cell says ${quoted(text)}, which can mean that it has no value.`

/** Letters of a cell that is more than a value. */
const longText = 60
/** Marks and words that stand for no value. */
const without =
  /^(?:[-\u2010-\u2015\u2212\u2026.*\u00b7_/\\ ]+|n\.?\s?[\\/]?\s?a\.?|n\.?\s?d\.?|nil|none|blank|tb[acd]|not (?:applicable|available|determined|tested|measured|specified))$/iu
const overRows = 'This cell goes over '
/** A merged cell. This is no doubt about a limit, which can hold for many rows. */
export const isAboutRows = (note: string) => note.startsWith(overRows)

export const saysNothing = (text: string) => without.test(text.trim())

/** How the file names the row or the column, when these are not the words of the question. */
function notesOfFit(
  asked: readonly string[],
  names: readonly string[],
  fit: Fit | undefined,
  what: { readonly name: string; readonly beside: string },
) {
  if (!fit || fit.level === 3 || !asked.length) return []
  const { around, without } = fit
  return [
    names.length
      ? `${what.name} is called ${nameOf(names)} in the file, and the question says ${nameOf(asked)}.`
      : `${what.name} has no name that is certain.`,
    ...(around.length
      ? [`Only ${what.beside} the value, and not in this name: ${listed(around)}.`]
      : []),
    ...(without.length ? [`The file does not say ${listed(without)} there.`] : []),
  ]
}

/** The name of a column in the file, when it is not the one of the question. */
export const notesOfHeading = (asked: readonly string[], headings: readonly string[]) =>
  notesOfFit(asked, headings, fitOf(asked, headings), { name: 'The column', beside: 'above' })

/** Two columns of a row are as close to the question. */
export const severalColumns = (headings: readonly (readonly string[])[]) =>
  `Several columns fit in this row: ${headings.map((one) => quoted(one.join(' > '))).join(', ')}. Set "heading" to all names over the right one.`

/** What a reader must know about a cell that was found by its names. */
export function notesOfNames(
  asked: Asked,
  { cell, table, row, heading, empty }: Read,
  { rows, drawn }: Pick<NamedPlace, 'rows' | 'drawn'>,
): readonly string[] {
  return [
    ...(empty
      ? [drawn ? drawnOnly : emptyCell]
      : saysNothing(cell.text)
        ? [noValue(cell.text)]
        : cell.text.length > longText
          ? ['This cell has a longer text, and a value can be any part of it.']
          : []),
    ...(rows.length > 1 ? [`${overRows}${rows.length} rows: ${listed(rows)}.`] : []),
    // The names of all these rows are said already.
    ...notesOfFit(
      rows.length > 1 && rows.some((text) => fitOf(asked.row, [text]).level === 3) ? [] : asked.row,
      table.label.map(({ text }) => text),
      row,
      { name: 'The row', beside: 'beside' },
    ),
    ...notesOfFit(
      asked.heading,
      table.headings.map(({ text }) => text),
      heading,
      { name: 'The column', beside: 'above' },
    ),
  ]
}
