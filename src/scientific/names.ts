import { invalidInput } from '../errors.ts'
import { normalizeScientificRelativeName, requiredString } from './input-values.ts'
import type {
  ScientificCompanionRequest,
  ScientificDatasetSummary,
  ScientificResource,
  ScientificStoreContent,
} from './reader.ts'

export { normalizeScientificRelativeName }

// What an inspection needs before it has found a reader.

const rolePattern = /^[a-z0-9][a-z0-9._-]*$/

export const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

/** The folders directly inside `path`, among the names of a supplied set of files. */
export const foldersIn = (names: Iterable<string>, path: string): readonly string[] => {
  const prefix = path ? `${path}/` : ''
  const found = new Set<string>()
  for (const name of names) {
    const end = name.startsWith(prefix) ? name.indexOf('/', prefix.length) : -1
    if (end > prefix.length) found.add(name.slice(prefix.length, end))
  }
  return [...found].sort(compareText)
}

/** Judge a store by the names of the objects that were found beside its metadata. */
export const storeContentOf = (
  names: Iterable<string>,
  otherwise: 'metadata-only' | 'not-supplied',
): ScientificStoreContent => {
  const metadata =
    /(?:^|\/)(?:\.z(?:array|attrs|group|metadata)|zarr\.json|attributes\.json|info)$/u
  for (const name of names) if (!metadata.test(name)) return 'data'
  return otherwise
}

/** The index to read when a caller names no dataset. Undefined when the file leaves a choice. */
export const mainDatasetIndex = (
  datasets: readonly Pick<ScientificDatasetSummary, 'id' | 'role'>[],
): number | undefined => {
  if (datasets.length === 1) return 0
  const main = datasets.findIndex(({ role }) => role === 'main')
  return main < 0 || datasets.some(({ role }, i) => role === 'main' && i !== main)
    ? undefined
    : main
}

export const normalizeScientificCompanionRequest = (
  value: Readonly<ScientificCompanionRequest>,
): ScientificCompanionRequest => {
  if (value.kind === 'relative-name') {
    return Object.freeze({
      kind: 'relative-name',
      name: normalizeScientificRelativeName(value.name),
    })
  }
  if (value.kind !== 'role') throw invalidInput('Scientific companion request kind is invalid')
  const role = requiredString(value.role, 'Scientific companion role').toLowerCase()
  if (!rolePattern.test(role)) {
    throw invalidInput('Scientific companion role must be a lowercase identifier')
  }
  const relativeName =
    value.relativeName === undefined
      ? undefined
      : normalizeScientificRelativeName(value.relativeName)
  return Object.freeze({
    kind: 'role',
    role,
    ...(relativeName === undefined ? {} : { relativeName }),
  })
}

/** Catalog selection and subsequent probes must interpret the same name and MIME hints. */
export const scientificResourceHints = (
  resource: Pick<ScientificResource, 'name' | 'mediaType'>,
) => {
  const path = resource.name?.split(/[?#]/u, 1)[0] ?? ''
  const leaf = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1).toLowerCase()
  const dot = leaf.lastIndexOf('.')
  const extension = dot < 0 || dot === leaf.length - 1 ? undefined : leaf.slice(dot + 1)
  const mediaType = resource.mediaType?.split(';', 1)[0]?.trim().toLowerCase() || undefined
  return { leaf, extension, mediaType }
}
