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

// Give these common image names priority over their companions in a folder.
export const commonMapImage = (name: string) => photoMapImage(name) || /\.tiff?$/iu.test(name)
export const photoMapImage = (name: string) => /\.(?:png|jpe?g)$/iu.test(name)

/** Discovery also accepts the short JPEG suffixes on a named file. */
export const hasWorldFileName = (name: string) =>
  /^.+\.[^.]+$/u.test(name) && (commonMapImage(name) || /\.jpe?$/iu.test(name))
