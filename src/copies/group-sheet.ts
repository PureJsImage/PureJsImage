import { throwIfAborted } from '../abort.ts'
import { Canvas } from '../blocks/results/canvas.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import type { SelectionOptions } from '../inspect/selection.ts'
import { splitPicture } from '../picture.ts'
import { pngOf, sheetPng } from '../sheet/png.ts'
import { readPatch } from '../sheet/read.ts'
import { fits, modelSize } from '../view/model-sizes.ts'
import type { Open } from './sheet.ts'
import type { CopyReport } from './types.ts'

const gap = 6
/** One line of small letters. */
const line = 12

/**
 * The largest pictures that fit in a sheet that a model takes without making it smaller. A group that
 * does not fit in the rest of a row starts a new one. `cells` has the position of each picture,
 * counted row by row.
 */
function layout(groups: readonly { readonly names: readonly string[] }[], count: number) {
  let best: { side: number; columns: number; height: number; cells: number[] } | undefined
  let least = Infinity
  for (let side = 208; side >= 96 && !best; side -= 8)
    for (let columns = 1; columns < 16; columns++) {
      const cells: number[] = []
      let at = 0
      // A group in one row is easier to read, and so is a sheet that is about as wide as high.
      let score = 0
      for (const { names } of groups) {
        const used = at % columns
        if (used + names.length > columns) {
          if (used) at += columns - used
          if (names.length > columns) score = 1
        }
        for (let i = 0; i < names.length && cells.length < count; i++) cells.push(at++)
      }
      const width = columns * (side + gap) + gap
      const rows = Math.floor((cells.at(-1) ?? 0) / columns) + 1
      const height = line + 2 * gap + rows * (side + line + gap)
      score += Math.abs(Math.log(width / height))
      if (score < least && fits(width, height, modelSize({}))) {
        least = score
        best = { side, columns, height, cells }
      }
    }
  return best
}

/** The file name, with as many folders as it takes to tell it from the other names of the group. */
function shortName(name: string, names: readonly string[]) {
  const paths = names.map((path) => `/${path.replaceAll('\\', '/')}`)
  const parts = name.split(/[\\/]/u)
  let end = parts.pop() ?? ''
  while (parts.length && paths.filter((path) => path.endsWith(`/${end}`)).length > 1)
    end = `${parts.pop()}/${end}`
  return end
}

/** The report with one picture of its groups. `1.2` is the second name of the first group. */
export async function withGroupSheet<T>(
  report: CopyReport<T>,
  open: Open<T>,
  platform: FormatPlatform,
  signal: AbortSignal | undefined,
): Promise<CopyReport<T>> {
  const { groups } = report
  const total = groups.reduce((sum, { names }) => sum + names.length, 0)
  if (!total) return report
  const png = await pngOf(platform)
  // More than 160 pictures never fit.
  let found: ReturnType<typeof layout>
  for (let count = Math.min(total, 160); !found; count--) found = layout(groups, count)
  const { side, columns, height, cells } = found
  const canvas = new Canvas(columns * (side + gap) + gap, height)
  const { width } = canvas
  canvas.text('1.2 is picture 2 of group 1.', gap, gap, 1, width)
  const files = new Map(report.files.map((file) => [file.name, file]))
  let [i, j] = [0, 0]
  for (const at of cells) {
    throwIfAborted(signal)
    const group = groups[i]
    const name = group?.names[j] ?? ''
    const picture = group?.pictures[j]
    const facts = files.get(name)
    const x = gap + (at % columns) * (side + gap)
    const y = line + gap + Math.floor(at / columns) * (side + line + gap)
    // Two shades of gray keep neighboring groups apart.
    const shade = i % 2 ? 84 : 48
    const area = { x: x - 3, y: y - 2, width: side + gap, height: side + line + 4 }
    canvas.fill(area, shade, shade, shade)
    // The end of a name says most. The number finds the name in the report when it is cut.
    const number = `${i + 1}.${j + 1} `
    const label = shortName(name, group?.names ?? [])
    const room = Math.floor(side / 6) - number.length
    const text = label.length > room ? `..${label.slice(2 - room)}` : label
    canvas.text(`${number}${text}`, x, y, 1, side)
    if (++j === group?.names.length) [i, j] = [i + 1, 0]
    if (!picture || !facts) continue
    try {
      const { file, options } = splitPicture<T, SelectionOptions>(picture, {})
      const patch = await readPatch(
        await open(file, signal ? { ...options, signal } : options),
        facts,
        {
          area: { x: 0, y: 0, width: facts.width, height: facts.height },
          step: Math.max(1, Math.max(facts.width, facts.height) / side),
        },
        platform,
      )
      const left = x + Math.floor((side - patch.width) / 2)
      canvas.picture(patch, left, y + line - 2 + Math.floor((side - patch.height) / 2), 1)
    } catch {
      // One file that cannot be read alone must not hide the other pictures.
      throwIfAborted(signal)
      canvas.text('Cannot be read again', x, y + line + 4, 1, side)
    }
  }
  const shown = cells.length
  const notes =
    shown < total ? [`The sheet shows the first ${shown} of ${total} pictures in groups.`] : []
  const bytes = await sheetPng(canvas, png, platform)
  return {
    ...report,
    notes: [...report.notes, ...notes],
    sheet: { bytes, mimeType: 'image/png', width, height },
  }
}
