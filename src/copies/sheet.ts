import { isFile } from '../host-globals.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import type { SelectionOptions } from '../inspect/selection.ts'
import { splitPicture } from '../picture.ts'
import { label } from '../picture-label.ts'
import { mostRows } from '../sheet/arrange.ts'
import { type Pair, pairSheet } from '../sheet/pairs.ts'
import type { Source } from '../sheet/read.ts'
import type { Question } from './address.ts'
import { position } from './closer.ts'
import type { CopyFile, CopyReport, Place } from './types.ts'

export { withGroupSheet } from './group-sheet.ts'

/** Opens a picture of the report again. */
export type Open<T> = (file: T, options: SelectionOptions) => Promise<Source>

/** The picture in `of`, as the caller gave it. */
interface Asked<T> {
  readonly asked: Question<T>
  readonly facts: Pick<CopyFile, 'width' | 'height'>
}

const same = (a: Place<unknown>['picture'], b: Place<unknown>['picture']) =>
  a.file === b.file && JSON.stringify({ ...a, file: '' }) === JSON.stringify({ ...b, file: '' })

function titleOf({ picture }: Place<unknown>) {
  const { file, ...choice } = picture
  const name = typeof file === 'string' ? file : isFile(file) ? file.name : 'picture'
  // The end of a path says most, and a long line would lose it.
  return label({ ...choice, file: name.split(/[\\/]/u).at(-1) ?? name })
}

/** The report with a picture of each place, turned and scaled to match, and the difference. */
export async function withSheet<T>(
  report: CopyReport<T>,
  { asked, facts }: Asked<T>,
  open: Open<T>,
  platform: FormatPlatform,
  signal: AbortSignal | undefined,
): Promise<CopyReport<T>> {
  const shown = report.places.slice(0, mostRows)
  if (!shown.length) return report
  const abort = signal ? { signal } : {}
  const opened = async (picture: Question<T>) => {
    const { file, options } = splitPicture<T, SelectionOptions>(picture, {})
    return open(file, { ...options, ...abort })
  }
  const pairs: Pair[] = []
  for (const [i, place] of shown.entries()) {
    const { picture, corners, box, kind, same: agree } = place
    const file = report.files.find((file) => same(file.picture, picture))
    const matrix = position(facts, corners)
    if (!file) continue
    pairs.push({
      title: `${i + 1}  ${titleOf(place)}`,
      label: [
        kind,
        `at ${box.x},${box.y}`,
        `${box.width}x${box.height}`,
        `same ${Math.round(100 * agree)}%`,
      ].join('  '),
      source: await opened(picture),
      size: file,
      matrix,
    })
  }
  const all = report.places.length
  const sheet = await pairSheet(
    await opened(asked),
    facts,
    pairs,
    [
      'The picture, the same place in each file, difference.',
      'Red: brighter or another color. Blue: darker.',
      ...(all > shown.length ? [`${shown.length} of ${all} places are shown.`] : []),
    ],
    platform,
  )
  const notes =
    all > shown.length ? [`The sheet shows the first ${shown.length} of ${all} places.`] : []
  return { ...report, notes: [...report.notes, ...notes], sheet }
}
