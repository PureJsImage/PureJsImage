import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import { compareNames } from '../inspect/collection.ts'
import type { PreviewPlatform } from '../inspect/preview.ts'
import { features } from '../locate/features.ts'
import { hammingDistance } from '../similarity.ts'
import type { ImageInput, ImageSource } from '../source.ts'
import { withSourceSession } from '../source.ts'
import { hashImageSource } from '../source-identity.ts'
import { type Catalog, selected } from './catalog.ts'
import { candidates, type Store, signatures } from './lists.ts'
import { describe } from './picture.ts'
import { equal, verify } from './search.ts'
import type { Address, CopyLink, CopyOptions, Entry, Place } from './types.ts'

export type Question<T = ImageInput> = T | (Omit<Address, 'file'> & { file: T })
function addressed<T>(input: Question<T>): input is Omit<Address, 'file'> & { file: T } {
  return typeof input === 'object' && input !== null && 'file' in input && !('read' in input)
}
export async function question<T extends ImageInput | string>(
  input: Question<T>,
  open: (file: T) => Promise<ImageSource>,
  options: CopyOptions,
  platform: PreviewPlatform,
) {
  const choice: Omit<Address, 'file'> & { file: T } = addressed<T>(input) ? input : { file: input }
  checkKeys(choice, ['file', 'frame', 'page', 'dataset'], 'picture')
  const { file, ...selection } = choice
  if (selection.page !== undefined && selection.dataset !== undefined)
    throw invalidInput('Choose a page or a dataset.')
  for (const [key, value] of Object.entries(selection))
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < (key === 'page' ? 1 : 0)
    )
      throw invalidInput('Choose a positive page or a zero-based dataset or frame.')
  const source = await open(file)
  const abort = options.signal ? { signal: options.signal } : {}
  const digest = (await withSourceSession(source, () => hashImageSource(source, abort))).digest
  const name = typeof file === 'string' ? file : file instanceof File ? file.name : 'question'
  const [e] = await describe(source, name, abort, platform, 1, [], { file: name, ...selection })
  if (!e) throw invalidInput('Choose a picture with a page or dataset.')
  return { ...e, stamp: '', digest: digest + e.facts.file.slice(name.length), members: [] }
}

function place(b: Entry, { from: _, to: __, ...link }: CopyLink): Place {
  const xs = link.corners.map((p) => p.x)
  const ys = link.corners.map((p) => p.y)
  const x = Math.max(0, Math.floor(Math.min(...xs)))
  const y = Math.max(0, Math.floor(Math.min(...ys)))
  const width = Math.min(b.facts.width, Math.ceil(Math.max(...xs))) - x
  const height = Math.min(b.facts.height, Math.ceil(Math.max(...ys))) - y
  return { ...link, picture: b.facts.picture, box: { x, y, width, height } }
}

export async function shortlist(store: Store, catalog: Catalog, a: Entry, options: CopyOptions) {
  const ranked = await candidates(
    store,
    catalog.parts,
    features(a.gray),
    options.signal,
    signatures(a),
    new Set(catalog.removed),
  )
  const entries = await selected(
    store,
    catalog,
    ranked.map((r) => r.id),
  )
  return { ranked, entries }
}
export async function lookup(
  a: Entry,
  options: CopyOptions,
  load: (e: Entry) => Promise<Entry>,
  { ranked, entries }: Awaited<ReturnType<typeof shortlist>>,
) {
  const places: Place[] = []
  const files = []
  const verified = new Map<string, CopyLink | undefined>()
  let checked = 0
  let bestVisual = 0
  for (const { id, score } of ranked) {
    throwIfAborted(options.signal)
    const b = entries.get(id)
    if (!b) continue
    let found: CopyLink | undefined
    if (a.digest === b.digest) found = equal(a, b, 'bytes')
    else if (
      a.pixels &&
      a.pixels === b.pixels &&
      a.facts.width === b.facts.width &&
      a.facts.height === b.facts.height
    )
      found = equal(a, b, 'pixels')
    else if (verified.has(b.digest)) found = verified.get(b.digest)
    else {
      if (checked >= 4 || (places.length && score < bestVisual * 0.6)) continue
      if (!checked) bestVisual = score
      const hash = hammingDistance(a.hash, b.hash) <= 10
      options.onProgress?.({
        phase: 'verify',
        file: b.facts.file,
        completed: ++checked,
        total: Math.min(4, ranked.length),
      })
      throwIfAborted(options.signal)
      found = verify(a, await load(b), { hash, ...(hash ? { mode: 0 } : {}) }, true)
      verified.set(b.digest, found)
    }
    if (found) {
      files.push(b.facts)
      places.push(place(b, found))
    }
  }
  places.sort(
    (a, b) => b.same - a.same || b.share - a.share || compareNames(a.picture.file, b.picture.file),
  )
  return { places, files }
}
