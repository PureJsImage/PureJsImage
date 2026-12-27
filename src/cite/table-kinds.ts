import type { Cell } from './cells.ts'
import { pairLines } from './pair-lines.ts'
import type { Look } from './table.ts'
import { type Model, modelsOf, type Value } from './table-model.ts'
import type { PageTable } from './table-types.ts'

/** Pairs of a name and a value that make a list. One of them is a line of a text. */
const leastPairs = 2

export interface FoundTable {
  readonly model: Model
  readonly kind: PageTable['kind']
}

/** All tables and lists of an upright page. */
export const tablesIn = (look: Look): readonly FoundTable[] => {
  const kinds = (models: readonly Model[]) =>
    models.flatMap((model) => {
      const kind = kindOf(model)
      return kind ? [{ model, kind }] : []
    })
  const found = kinds(modelsOf(look))
  const taken = new Set(found.flatMap(({ model }) => wordsIn(model)))
  return [...found, ...kinds(pairLines(look, taken))]
}

/** All words of a table with its names. */
export const wordsIn = ({ title, columns, rows }: Model) =>
  [
    ...(title ? [title] : []),
    ...columns.flat(),
    ...rows.flatMap(({ names, values }) => [...names, ...values.map(({ cell }) => cell)]),
  ].flatMap(({ words }) => words)

/** "Contents" over a list, or dots from the names to numbers that grow from row to row. */
function isContents({ title, columns, rows }: Model) {
  if (
    [title, ...columns.flat()].some((cell) => cell && /^(?:table of )?contents$/iu.test(cell.text))
  )
    return true
  const dotted = rows.filter(
    ({ names, values }) =>
      names.some(({ text }) => /\.{5}/u.test(text)) || values.some(({ cell }) => cell.led),
  ).length
  const pages = rows.flatMap(({ values }) => values.flatMap(({ cell: { text } }) => text || []))
  return (
    dotted > 0 &&
    pages.every((text, i) => /^\d{1,4}$/u.test(text) && !(+text < +(pages[i - 1] ?? 0)))
  )
}

/**
 * What a model is. Two columns of running text, the words of a drawing and the foot of a page stand
 * in rows too. So a table without lines has headings or numbers, and a list has colons or numbers.
 */
function kindOf(model: Model): PageTable['kind'] | undefined {
  const values = model.rows.flatMap((row) => row.values)
  const filled = values.filter(({ empty, isName }) => !empty && !isName)
  const isMost = (test: (value: Value) => boolean) =>
    filled.length > 0 && 2 * filled.filter(test).length >= filled.length
  // Nobody can use a table whose letters are not known. A note says that the page has such ones.
  if (isMost(({ cell: { text } }) => 2 * (text.split('\ufffd').length - 1) > text.length)) return
  const isNumber = ({ cell }: Value) => cell.value
  const hasHeading = ({ table }: Value) => table.headings.length > 0
  const isPair = ({ table: { label } }: Value) => /[:：=]$/u.test(label.at(-1)?.text ?? '')
  if (model.list)
    return filled.filter(({ table }) => table.label.length).length >= leastPairs
      ? 'list'
      : undefined
  if (isContents(model) || values.length < 2) return
  // The numbers along the axis of a chart stand in one row, and nothing names them.
  const isWord = ({ text }: Cell) => /\p{L}/u.test(text)
  if (
    model.rows.length < 2 &&
    ![...model.columns.flat(), ...model.rows.flatMap(({ names }) => names)].some(isWord)
  )
    return
  if (model.columns.length === 1 && !model.drawn && !filled.some(hasHeading))
    return filled.length >= leastPairs && (isMost(isPair) || isMost(isNumber)) ? 'list' : undefined
  // One cell without a heading, such as "MADE IN | CHINA" on a label.
  if (filled.length < 2 && !filled.some(hasHeading)) return
  return filled.length && (model.drawn || isMost(hasHeading) || isMost(isNumber))
    ? 'table'
    : undefined
}
