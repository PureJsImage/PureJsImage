import type { CiteAnswer } from '../cite/types.ts'
import { invalidInput } from '../errors.ts'
import type { Answer } from './types.ts'

type PlaceLine = Omit<Answer, 'file'>

/** Keep the same place name for limits from a second measurement. */
export function placeLines({ places, citations, reason }: CiteAnswer, unit: string | undefined) {
  if (!places) throw invalidInput('Set above or below for each place.')
  const { rows, invalid, pictures, csv, nextOffset, cautions } = places
  const lines: PlaceLine[] = []
  for (const [i, place] of [...rows, ...invalid].entries()) {
    const { x, y, stage, ratio, reason } = place
    const citation = citations[i]
    if (!citation) throw invalidInput('Missing citation of a place.')
    const picture = pictures[i]
    lines.push({
      item: `${x},${y}`,
      ...(stage ? { text: `X ${stage.x}, Y ${stage.y} ${stage.unit}` } : {}),
      ...(ratio === null ? {} : { value: ratio, unit: unit ?? '1' }),
      state: reason ? 'unclear' : cautions.length ? 'look' : 'yes',
      notes: [...(reason ? [reason] : []), ...cautions, ...places.warnings],
      citations: [citation],
      ...(picture ? { picture } : {}),
      ...(i === 0 && csv ? { spectraCsv: csv } : {}),
    })
  }
  if (nextOffset !== undefined || !lines.length)
    lines.push({
      state: places.answer.matches || places.answer.invalid ? 'unclear' : 'no',
      citations: [],
      notes: [reason, ...cautions, ...places.warnings],
    })
  return lines
}
