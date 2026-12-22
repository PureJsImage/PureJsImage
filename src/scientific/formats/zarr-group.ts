import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { normalizeZarrObjectPath, parseZarrNodeJson, type ZarrStore } from '../../zarr/core.ts'
import type { ScientificCompanionResolver } from '../reader.ts'

export const maximumListedArrays = 256
const maximumFolders = 1024
const maximumDepth = 8

type Attributes = Readonly<Record<string, unknown>>

export interface ZarrGroupListing {
  readonly paths: readonly string[]
  /** Attributes that the consolidated metadata of the group repeats, by node path. */
  readonly attributes: ReadonlyMap<string, Attributes>
}

export const isRecord = (value: unknown): value is Attributes =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// GeoZarr has a `multiscales` attribute too, but only in OME-Zarr it is a list.
const isOme = ({ ome, multiscales, plate }: Attributes) =>
  isRecord(ome) || Array.isArray(multiscales) || isRecord(plate)

const refuseOme = (path: string): never => {
  // Its levels, axes and scales mean more than separate arrays would say.
  throw unsupportedOperation(`This Zarr group holds OME-Zarr images. Open the folder ${path} alone`)
}

/** Array paths and attributes of consolidated metadata, or undefined when the group has none. */
const consolidated = (format: 2 | 3, json: unknown): ZarrGroupListing | undefined => {
  const block = format === 3 && isRecord(json) ? json.consolidated_metadata : json
  const nodes = isRecord(block) ? block.metadata : undefined
  if (!isRecord(nodes)) return undefined
  const paths: string[] = []
  const attributes = new Map<string, Attributes>()
  for (const [key, value] of Object.entries(nodes)) {
    const leaf = key.slice(key.lastIndexOf('/') + 1)
    const path = format === 3 ? key : key.slice(0, Math.max(0, key.length - leaf.length - 1))
    if (format === 3) {
      if (!isRecord(value)) continue
      if (value.node_type === 'array') paths.push(path)
      if (isRecord(value.attributes)) attributes.set(path, value.attributes)
    } else if (leaf === '.zarray') paths.push(path)
    else if (leaf === '.zattrs' && isRecord(value)) attributes.set(path, value)
  }
  for (const [path, value] of attributes) if (path && isOme(value)) refuseOme(path)
  return { paths: paths.filter(Boolean).map(normalizeZarrObjectPath), attributes }
}

/** Walk the folders of a store from its group. An array is never entered. */
const walk = async (
  store: ZarrStore,
  folders: NonNullable<ScientificCompanionResolver['folders']>,
  signal: AbortSignal | undefined,
): Promise<ZarrGroupListing> => {
  const paths: string[] = []
  const attributes = new Map<string, Attributes>()
  const groups = ['']
  let visited = 0
  for (const group of groups) {
    const root = store.prefix.replace(/\/$/u, '')
    const inside = [root, group].filter(Boolean).join('/')
    for (const name of await folders(inside, signal ? { signal } : {})) {
      throwIfAborted(signal)
      if (name.startsWith('.') || name === '__MACOSX') continue
      if (++visited > maximumFolders) throw limitExceeded('The Zarr group has over 1024 folders')
      const path = normalizeZarrObjectPath(group ? `${group}/${name}` : name)
      const array =
        store.format === 2 && (await store.resolve(`${path}/.zarray`, signal)) !== undefined
      const node = array
        ? undefined
        : await store.readJsonOptional(
            `${path}/${store.format === 2 ? '.zgroup' : 'zarr.json'}`,
            signal,
          )
      const kind = array ? 'array' : parseZarrNodeJson(node)?.nodeType
      if (kind === 'array') paths.push(path)
      if (kind !== 'group') continue
      const own = (await store.openGroup(path, signal)).attributes
      if (isOme(own)) refuseOme(path)
      attributes.set(path, own)
      if (path.split('/').length < maximumDepth) groups.push(path)
    }
  }
  return { paths, attributes }
}

/**
 * Find the arrays below a group. Consolidated metadata names them. Without it, only a store that
 * can list its folders tells.
 */
export const listZarrArrays = async (
  store: ZarrStore,
  companions: ScientificCompanionResolver,
  signal?: AbortSignal,
): Promise<ZarrGroupListing> => {
  const declared = consolidated(
    store.format,
    await store.readJsonOptional(store.format === 3 ? 'zarr.json' : '.zmetadata', signal),
  )
  const listing =
    declared ??
    (companions.folders
      ? await walk(store, companions.folders.bind(companions), signal)
      : undefined)
  if (!listing)
    throw unsupportedOperation(
      'This Zarr group has no consolidated metadata and cannot be listed. Open one array by its own metadata',
    )
  if (listing.paths.length > maximumListedArrays)
    throw limitExceeded(`The Zarr group holds more than ${maximumListedArrays} arrays`)
  if (!listing.paths.length) {
    if ((await companions.storeContent?.()) === 'not-supplied')
      throw invalidInput('A Zarr group requires the companion folder that holds its arrays')
    throw unsupportedOperation('This Zarr group holds no arrays')
  }
  return listing
}
