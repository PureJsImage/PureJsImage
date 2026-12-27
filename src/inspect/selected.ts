import { invalidInput, limitExceeded } from '../errors.ts'
import { planeIndices, previewLevel } from './describe.ts'
import { namedInput, relativeName } from './source.ts'
import type { Inspection, NamedInput } from './types.ts'

export const maximumFiles = 8192

export function folderOf(path: string) {
  return path.slice(0, path.lastIndexOf('/') + 1)
}
export function leafOf(path: string) {
  return path.slice(path.lastIndexOf('/') + 1)
}

/** Reopen an inventory primary using only the supplied files. Recheck its live metadata
 * before applying saved coordinates. The inventory itself never grants file access. */
export function selectInput(files: readonly (File | NamedInput)[], primary: string) {
  if (files.length > maximumFiles) throw limitExceeded('Select at most 8192 files')
  const path = relativeName(primary)
  const base = folderOf(path)
  const companions: NamedInput[] = []
  let selected: NamedInput | undefined
  const names = new Set<string>()
  for (const file of files) {
    const item = namedInput(file)
    if (!item.name.startsWith(base)) continue
    if (names.has(item.name)) throw invalidInput('Duplicate selected file name')
    names.add(item.name)
    if (item.name === path) selected = item
    else companions.push({ name: item.name.slice(base.length), input: item.input })
  }
  if (!selected) throw invalidInput('Select the matching local file to open this entry')
  return { input: selected.input, name: leafOf(path), companions }
}

/** Use the lower middle index for a gallery, only when a single X/Y dataset or main picture is known. */
export function thumbnailSelection(
  entry: Pick<Inspection, 'datasets' | 'datasetCount' | 'image' | 'status'>,
  width: number,
) {
  // Compare roles only when the entry lists every dataset of the file.
  const complete = entry.datasets.length === entry.datasetCount
  const mains = complete ? entry.datasets.filter(({ role }) => role === 'main') : []
  const dataset = entry.datasetCount === 1 ? entry.datasets[0] : mains[1] ? undefined : mains[0]
  if (
    entry.status !== 'open' ||
    !dataset?.width ||
    !dataset.height ||
    !dataset.operations.includes('preview')
  )
    return
  const middle = (length: number) => Math.floor((length - 1) / 2)
  if (entry.image) {
    return {
      width,
      height: width,
      ...(dataset.frames && dataset.frames > 1 ? { frame: middle(dataset.frames) } : {}),
    }
  }
  const [x, y] = planeIndices(dataset)
  if (x < 0 || y < 0) return
  const level = previewLevel(dataset, width)
  const fixed: [string, number][] = []
  for (const [i, axis] of dataset.axes.entries()) {
    const n = level?.lengths[i] ?? axis.length
    if (n > 1 && i !== x && i !== y) fixed.push([axis.id, middle(n)])
  }
  return {
    width,
    height: width,
    ...(level ? { level: level.level } : {}),
    ...(fixed.length ? { at: Object.fromEntries(fixed) } : {}),
  }
}
