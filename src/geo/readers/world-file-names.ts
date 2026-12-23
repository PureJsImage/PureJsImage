import { invalidInput } from '../../errors.ts'
import { normalizeScientificRelativeName } from '../../scientific/input-values.ts'

export const leafParts = (name: string): { readonly stem: string; readonly extension: string } => {
  const normalized = normalizeScientificRelativeName(name)
  const slash = normalized.lastIndexOf('/')
  const directory = slash < 0 ? '' : normalized.slice(0, slash + 1)
  const leaf = slash < 0 ? normalized : normalized.slice(slash + 1)
  const dot = leaf.lastIndexOf('.')
  if (dot < 1 || dot === leaf.length - 1) {
    throw invalidInput('World-file image resource needs an unambiguous extension')
  }
  return Object.freeze({
    stem: `${directory}${leaf.slice(0, dot)}`,
    extension: leaf.slice(dot + 1).toLowerCase(),
  })
}

export const worldFileNames = (name: string): readonly string[] => {
  const { stem, extension } = leafParts(name)
  const conventional =
    extension === 'tif' || extension === 'tiff'
      ? `${stem}.tfw`
      : extension === 'jpg' || extension === 'jpeg' || extension === 'jpe'
        ? `${stem}.jgw`
        : extension === 'png'
          ? `${stem}.pgw`
          : undefined
  if (conventional === undefined) return Object.freeze([])
  return Object.freeze([...new Set([conventional, `${stem}.${extension}w`, `${stem}.wld`])])
}

/** The file names for which discovery looks for a world file. */
export const hasWorldFileName = (name: string) => /^.+\.(?:jpe?g?|tiff?|png)$/iu.test(name)
