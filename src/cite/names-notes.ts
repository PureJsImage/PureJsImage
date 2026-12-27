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

/** Letters of a cell that is more than a value. */
const longText = 60
/** Marks and words that stand for no value. */
const without =
  /^(?:[-\u2010-\u2015\u2212\u2026.*\u00b7_/\\ ]+|n\.?\s?[\\/]?\s?a\.?|n\.?\s?d\.?|nil|none|blank|tb[acd]|not (?:applicable|available|determined|tested|measured|specified))$/iu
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

/** What a reader must know about a cell that was found by its names. */
export function notesOfNames(
  asked: Asked,
  { cell, table, row, heading, empty }: Read,
  { rows, struck, drawn }: Pick<NamedPlace, 'rows' | 'struck' | 'drawn'>,
): readonly string[] {
  return [
    ...(empty
      ? [
          drawn
            ? 'This cell has no words, and something is drawn in it, such as a check mark. Look at the picture.'
            : 'This cell is empty. The page has no words at this place.',
        ]
      : saysNothing(cell.text)
        ? [`The cell says ${quoted(cell.text)}, which can mean that it has no value.`]
        : cell.text.length > longText
          ? ['This cell has a longer text, and a value can be any part of it.']
          : []),
    ...(struck ? ['A line runs through these words, so they can be crossed out.'] : []),
    ...(rows.length > 1 ? [`This cell goes over ${rows.length} rows: ${listed(rows)}.`] : []),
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
