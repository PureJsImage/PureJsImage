import { type AbortOptions, throwIfAborted } from '../abort.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import { commonMapImage } from '../geo/readers/world-file-names.ts'
import {
  foldersIn,
  normalizeScientificCompanionRequest,
  storeContentOf,
} from '../scientific/names.ts'
import type { ScientificCompanionResolver } from '../scientific/reader.ts'
import { type ImageSource, withSourceSession } from '../source.ts'
import { hashImageSource } from '../source-identity.ts'
import { planeIndices, previewLevel } from './describe.ts'
import { discover } from './discover.ts'
import { inspectionLimits } from './limits.ts'
import { namedInput, relativeName, sourceFor } from './source.ts'
import type { Inspection, InspectionLimits, NamedInput } from './types.ts'

export interface ScanOptions extends AbortOptions {
  readonly limits?: InspectionLimits
  /** Require full content checks within maxIdentityBytes. */
  readonly strict?: boolean
}

export const storeRoots = ['.zgroup', '.zarray', 'zarr.json'] as const
export const maximumFiles = 8192
export const maximumInventoryBytes = 16 * 1024 * 1024
export const maximumDepth = 16

export type MemberRole =
  | 'primary'
  | 'header'
  | 'data'
  | 'index'
  | 'ibd'
  | 'world'
  | 'projection'
  | 'store-metadata'
  | 'store-member'
  | 'companion'
export interface InventoryMember {
  readonly path: string
  readonly role: MemberRole
  readonly byteLength: number
  /** Only present after a complete content pass. Sizes never authorize reuse. */
  readonly sha256?: string
}

export type Difference = 'shape' | 'bands' | 'calibration' | 'sample-type' | 'incomplete'
export interface InventoryEntry
  extends Pick<
    Inspection,
    | 'status'
    | 'code'
    | 'verified'
    | 'reader'
    | 'format'
    | 'image'
    | 'datasetCount'
    | 'datasets'
    | 'nextDataset'
    | 'message'
    | 'required'
  > {
  readonly primary: string
  readonly members: readonly InventoryMember[]
  readonly differences?: readonly Difference[]
  readonly comparedWith?: string
}

export interface SkippedInput {
  readonly path: string
  readonly reason: 'symlink' | 'special' | 'unreadable' | 'hidden' | 'depth' | 'invalid-name'
}

export interface Inventory {
  readonly kind: 'purejsimage-inventory'
  readonly schemaVersion: 1
  readonly entries: readonly InventoryEntry[]
  readonly skipped: readonly SkippedInput[]
  readonly summary: {
    readonly files: number
    readonly groups: number
    readonly datasets: number
    readonly open: number
    readonly attention: number
    readonly skipped: number
    readonly verifiedFiles: number
  }
}

export interface CollectionSource {
  readonly source: ImageSource
  readonly sha256?: string
}

export interface ScanHooks {
  cached?(
    primary: string,
    sources: ReadonlyMap<string, CollectionSource>,
  ): Promise<InventoryEntry | undefined>
  save?(entry: InventoryEntry): Promise<void>
}

export function compareNames(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}
export function folderOf(path: string) {
  return path.slice(0, path.lastIndexOf('/') + 1)
}
export function leafOf(path: string) {
  return path.slice(path.lastIndexOf('/') + 1)
}
export function isStoreMarker(path: string) {
  return storeRoots.some((root) => root === leafOf(path))
}

function priority(path: string) {
  if (isStoreMarker(path)) return 0
  if (/\.hdr$/iu.test(path)) return 1
  if (/\.(?:imzml|ome\.tiff?)$/iu.test(path)) return 2
  if (commonMapImage(path)) return 3
  return 4
}

function memberRole(reader: string | undefined, primary: boolean, path: string): MemberRole {
  if (reader === 'purejsimage/envi') return primary ? 'header' : 'data'
  if (reader === 'purejsimage/imzml') return primary ? 'index' : 'ibd'
  if (primary) return 'primary'
  if (reader === 'purejsimage/geo/world-file') return /\.prj$/iu.test(path) ? 'projection' : 'world'
  return 'companion'
}

async function indexFiles(inputs: readonly (File | NamedInput)[], options: ScanOptions) {
  if (inputs.length > maximumFiles) throw limitExceeded('Select at most 8192 files')
  const indexed = new Map<string, CollectionSource>()
  throwIfAborted(options.signal)
  const files = inputs.map(namedInput).sort((a, b) => compareNames(a.name, b.name))
  const { maxIdentityBytes } = inspectionLimits(options.limits)
  let remaining = options.strict ? maxIdentityBytes : Math.min(maxIdentityBytes, 256 * 1024 * 1024)
  const problems: SkippedInput[] = []
  let previous: string | undefined
  for (const { name, input } of files) {
    throwIfAborted(options.signal)
    if (name === previous) throw invalidInput('Duplicate relative name after Unicode normalization')
    previous = name
    const source = await sourceFor(input, options.signal)
    if (options.strict && source.size > remaining)
      throw limitExceeded('Strict content verification exceeds maxIdentityBytes')
    let sha256: string | undefined
    if (source.size <= remaining && (options.strict || source.size <= 32 * 1024 * 1024)) {
      remaining -= source.size
      try {
        sha256 = (
          await withSourceSession(source, () =>
            hashImageSource(source, options.signal ? { signal: options.signal } : {}),
          )
        ).digest
      } catch (error) {
        throwIfAborted(options.signal)
        if (options.strict) throw error
        problems.push({ path: name, reason: 'unreadable' })
        continue
      }
    }
    indexed.set(name, { source, ...(sha256 ? { sha256 } : {}) })
  }
  return { indexed, problems }
}

/** Resolve only explicitly selected names in the primary's own directory tree. */
export function collectionInput(
  primary: string,
  sources: ReadonlyMap<string, CollectionSource>,
  used?: Set<string>,
) {
  const file = sources.get(primary)
  if (!file) throw invalidInput('Missing collection primary')
  const base = folderOf(primary)
  const companions: ScientificCompanionResolver = {
    async resolve(raw, options) {
      throwIfAborted(options?.signal)
      const request = normalizeScientificCompanionRequest(raw)
      const name = request.kind === 'relative-name' ? request.name : request.relativeName
      if (!name) return
      const path = base + relativeName(name)
      const entry = sources.get(path)
      if (path === primary || !entry) return
      used?.add(path)
      return { id: `member:${path}`, source: entry.source, name }
    },
    async storeContent() {
      const names = [...sources.keys()].filter((path) => path !== primary && path.startsWith(base))
      return storeContentOf(names, 'metadata-only')
    },
    folders: async (path) => foldersIn(sources.keys(), (base + path).replace(/\/$/u, '')),
  }
  return { input: file.source, name: leafOf(primary), companions }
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

async function inspectGroup(
  primary: string,
  sources: ReadonlyMap<string, CollectionSource>,
  options: ScanOptions,
) {
  const used = new Set<string>()
  const { input, name, companions } = collectionInput(primary, sources, used)
  const { signal, limits } = options
  const settings = { name, companions, ...(signal && { signal }), ...(limits && { limits }) }
  const { inspect } = await import('./address.ts')
  const report = await inspect(input, settings, discover)
  const {
    reader,
    status,
    code,
    verified,
    datasetCount,
    datasets,
    format,
    message,
    required,
    image,
    nextDataset,
  } = report
  const base = folderOf(primary)
  const family = reader?.id.includes('zarr') || reader?.id === 'purejsimage/zspy'
  // A group that did not open can still hold images that open one by one.
  const nested =
    reader?.id === 'purejsimage/zarr' &&
    !datasetCount &&
    [...sources.keys()].some(
      (path) => path !== primary && path.startsWith(base) && isStoreMarker(path),
    )
  const store = isStoreMarker(primary) && family && !nested
  if (nested) used.clear()
  else if (store) {
    // One acquisition, even for stores containing thousands of individual chunks.
    for (const path of sources.keys()) if (path.startsWith(base)) used.add(path)
  } else if (!reader && status !== 'ambiguous') used.clear()
  used.delete(primary)
  const members: InventoryMember[] = []
  for (const path of [primary, ...Array.from(used).sort(compareNames)]) {
    const file = sources.get(path)
    if (!file) throw invalidInput('Missing selected member')
    const role = store
      ? path === primary
        ? 'store-metadata'
        : 'store-member'
      : memberRole(reader?.id, path === primary, path)
    members.push({
      path,
      role,
      byteLength: file.source.size,
      ...(file.sha256 ? { sha256: file.sha256 } : {}),
    })
  }
  return {
    primary,
    members,
    status,
    code,
    verified,
    datasetCount,
    datasets,
    ...(image ? { image } : {}),
    ...(reader ? { reader } : {}),
    ...(nextDataset !== undefined ? { nextDataset } : {}),
    ...(format ? { format } : {}),
    ...(message ? { message } : {}),
    ...(required ? { required } : {}),
  } satisfies InventoryEntry
}

const meaning = (dataset: InventoryEntry['datasets'][number]) =>
  JSON.stringify([
    dataset.components,
    dataset.spatialReference,
    dataset.noData,
    dataset.otherNoData,
    dataset.validRange,
    dataset.noDataRange,
  ])

/** Compare single datasets from the same reader, without implying physical registration. */
export function differences(reference: InventoryEntry, entry: InventoryEntry): Difference[] {
  if (entry.status !== 'open') return ['incomplete']
  const left = reference.datasets[0],
    right = entry.datasets[0]
  if (
    !left ||
    !right ||
    reference.datasetCount !== 1 ||
    entry.datasetCount !== 1 ||
    reference.reader?.id !== entry.reader?.id
  )
    return ['shape']
  const result: Difference[] = []
  if (left.channels !== right.channels) result.push('bands')
  if (
    left.width !== right.width ||
    left.height !== right.height ||
    left.axes.length !== right.axes.length ||
    left.axes.some((axis, index) => {
      const b = right.axes[index]
      return axis.id !== b?.id || axis.length !== b.length || axis.kind !== b.kind
    })
  )
    result.push('shape')
  if (left.sampleType !== right.sampleType) result.push('sample-type')
  if (
    meaning(left) !== meaning(right) ||
    left.axes.some((axis, index) => {
      const b = right.axes[index]
      return (
        axis.unit !== b?.unit ||
        JSON.stringify(axis.calibration) !== JSON.stringify(b?.calibration) ||
        JSON.stringify(axis.coordinates) !== JSON.stringify(b?.coordinates)
      )
    })
  )
    result.push('calibration')
  return result
}

export async function scanInputs(
  inputs: readonly (File | NamedInput)[],
  options: ScanOptions,
  skipped: readonly SkippedInput[] = [],
  hooks: ScanHooks = {},
) {
  const { indexed, problems } = await indexFiles(inputs, options)
  const order = [...indexed.keys()].sort(
    (a, b) =>
      priority(a) - priority(b) ||
      (isStoreMarker(a) ? a.split('/').length - b.split('/').length : 0) ||
      compareNames(a, b),
  )
  const claimed = new Set<string>()
  const results: InventoryEntry[] = []
  let size = 0
  const encoder = new TextEncoder()
  for (const primary of order) {
    throwIfAborted(options.signal)
    if (claimed.has(primary)) continue
    const cached = await hooks.cached?.(primary, indexed)
    const entry = cached ?? (await inspectGroup(primary, indexed, options))
    for (const member of entry.members) claimed.add(member.path)
    size += encoder.encode(JSON.stringify(entry)).length + 1
    if (size > maximumInventoryBytes)
      throw limitExceeded('Inventory exceeds 16 MiB. Select a smaller directory.')
    results.push(entry)
    if (!cached) await hooks.save?.(entry)
  }
  results.sort((a, b) => compareNames(a.primary, b.primary))
  const reference = new Map<string, InventoryEntry>()
  for (const entry of results)
    if (
      entry.status === 'open' &&
      entry.reader &&
      entry.datasetCount === 1 &&
      !reference.has(entry.reader.id)
    )
      reference.set(entry.reader.id, entry)
  const entries = results.map((entry) => {
    const ref = entry.reader && reference.get(entry.reader.id)
    const changes =
      entry.status !== 'open'
        ? ['incomplete' as const]
        : ref && entry.datasetCount === 1
          ? differences(ref, entry)
          : []
    if (!changes.length) return entry
    return {
      ...entry,
      differences: changes,
      ...(ref && entry.status === 'open' ? { comparedWith: ref.primary } : {}),
    }
  })
  const exclusions = [...skipped, ...problems].sort((a, b) => compareNames(a.path, b.path))
  const open = entries.filter((entry) => entry.status === 'open').length
  const inventory: Inventory = {
    kind: 'purejsimage-inventory',
    schemaVersion: 1,
    entries,
    skipped: exclusions,
    summary: {
      files: inputs.length,
      groups: entries.length,
      datasets: entries.reduce((total, entry) => total + entry.datasetCount, 0),
      open,
      attention: entries.length - open,
      skipped: exclusions.length,
      verifiedFiles: [...indexed.values()].filter((file) => file.sha256).length,
    },
  }
  if (encoder.encode(JSON.stringify(inventory)).length > maximumInventoryBytes)
    throw limitExceeded('Select fewer files for the inventory')
  return { inventory, sources: indexed }
}

/** Group only the files supplied by the caller. No paths or URLs are opened. */
export async function scan(
  files: readonly (File | NamedInput)[],
  options: ScanOptions = {},
): Promise<Inventory> {
  return (await scanInputs(files, options)).inventory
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
