import type { AbortOptions } from '../abort.ts'
import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import type { asPicture, PictureOf } from '../codec.ts'
import {
  failureCode,
  ImageError,
  invalidInput,
  limitExceeded,
  unsupportedFormat,
} from '../errors.ts'
import type { EvidenceContext } from '../evidence.ts'
import { checkHost } from '../host-globals.ts'
import {
  bindImageSourceSignal,
  type ImageSource,
  type ImageSourceReadOptions,
  isSessionManagedSource,
  readExactly,
  sourceSessionEnd,
  sourceSessionStart,
  withSourceSession,
} from '../source.ts'
import type { SourceIdentity } from '../source-identity.ts'
import { getImageSourceIdentity, normalizeSourceIdentity } from '../source-identity-values.ts'
import type {
  NormalizedScientificDatasetDescriptor,
  ScientificDataset,
  ScientificMetadataObject,
} from './dataset.ts'
import { normalizeScientificMetadataObject } from './dataset.ts'
import { positiveInteger, requiredString } from './input-values.ts'
import {
  compareText,
  foldersIn,
  mainDatasetIndex,
  normalizeScientificCompanionRequest,
  normalizeScientificRelativeName,
  storeContentOf,
} from './names.ts'

export {
  foldersIn,
  mainDatasetIndex,
  normalizeScientificCompanionRequest,
  normalizeScientificRelativeName,
  storeContentOf,
}

/** One named input resource used by a scientific reader. */
export interface ScientificResource {
  readonly id: string
  readonly source: ImageSource
  readonly name?: string
  readonly mediaType?: string
}

export type ScientificCompanionRequest =
  | {
      readonly kind: 'relative-name'
      readonly name: string
    }
  | {
      readonly kind: 'role'
      readonly role: string
      readonly relativeName?: string
    }

/**
 * What stands behind a chunk that does not resolve.
 * - `data`: the store holds data objects. The chunk was never written.
 * - `metadata-only`: the folder is there and holds only metadata.
 * - `not-supplied`: the caller gave metadata without its store.
 */
export type ScientificStoreContent = 'data' | 'metadata-only' | 'not-supplied'

/** Runtime adapter for resolving format companions without portable filesystem assumptions. */
export interface ScientificCompanionResolver {
  resolve(
    request: Readonly<ScientificCompanionRequest>,
    options?: Readonly<AbortOptions>,
  ): Promise<ScientificResource | undefined>
  /** Readers use this to tell an unwritten chunk from a missing one. Leave it out for `data`. */
  storeContent?(): Promise<ScientificStoreContent>
  /**
   * Names of the folders directly inside a folder of the store, sorted. An empty path is the folder
   * of the primary. Leave it out when the store cannot be listed, as over HTTP.
   */
  folders?(path: string, options?: Readonly<AbortOptions>): Promise<readonly string[]>
}

export interface ScientificProbeLimits {
  /** Sum of logical bytes admitted across all probe reads and resources. */
  readonly maxTotalBytes: number
  /** Number of non-empty source reads admitted across all probes and resources. */
  readonly maxTotalReads: number
  /** Number of reader probes that may execute during one detection. */
  readonly maxReaders: number
  /** Largest single logical source read a probe may request. */
  readonly maxReadBytes: number
  /** Total companion resolver calls admitted across all reader probes. */
  readonly maxCompanionResolutions: number
}

export type ScientificProbeLimitOptions = Partial<ScientificProbeLimits>

export const defaultScientificProbeLimits: Readonly<ScientificProbeLimits> = Object.freeze({
  maxTotalBytes: 65_536,
  maxTotalReads: 64,
  maxReaders: 64,
  maxReadBytes: 16_384,
  maxCompanionResolutions: 32,
})

export interface ScientificOpenContext extends AbortOptions {
  readonly primary: ScientificResource
  readonly companions?: ScientificCompanionResolver
  /** Explicitly select a registered reader and bypass probing. */
  readonly readerId?: string
  /** Disambiguate explicitly registered versions of one reader ID. */
  readonly readerVersion?: string
  readonly probeLimits?: ScientificProbeLimitOptions
  /** Decoded chunk bytes to retain for participating HDF5 readers. EIGER
   * shares this limit across all selected companions. Disabled by default. */
  readonly hdf5ChunkCacheBytes?: number
  /** @internal Codecs for pictures inside the file, such as the WebP tiles of a TIFF. */
  readonly embeddedCodecs?: readonly import('../codec.ts').ImageCodec[]
  /** Optional caller-owned execution evidence. No collector is created by default. */
  readonly evidence?: EvidenceContext
}

export interface ScientificReaderDescriptor {
  readonly id: string
  /**
   * Part of the identity of a dataset in evidence, caches and saved measurements. Raise it when a
   * file that the last release opened now gives other samples, components, coordinates, no-data
   * values or another place under the same dataset ID.
   */
  readonly version: string
  readonly format: string
  /** Lowercase extensions without a leading dot. Hints never override bytes. */
  readonly extensions: readonly string[]
  readonly mediaTypes: readonly string[]
  readonly capabilities: ScientificMetadataObject
}

export interface ScientificProbeResult {
  /** Inclusive confidence from 0 (not this format) through 1 (definitive match). */
  readonly confidence: number
  readonly reason?: string
}

/** What a picture is for, when a file stores its main picture beside smaller ones. */
export type ScientificDatasetRole = 'main' | 'label' | 'overview' | 'thumbnail'

export interface ScientificDatasetSummary {
  readonly id: string
  readonly name?: string
  /** Set by readers of files that name their pictures, such as whole slides. */
  readonly role?: ScientificDatasetRole
  readonly descriptor: NormalizedScientificDatasetDescriptor
  readonly identity: ScientificDatasetIdentity
  readonly metadata?: ScientificMetadataObject
}

export interface ScientificDatasetResourceIdentity {
  readonly id: string
  readonly identity: SourceIdentity
}

/** Complete semantic identity of one dataset exposed by a scientific document. */
export interface ScientificDatasetIdentity {
  readonly kind: 'scientific-dataset'
  readonly reader: ScientificDocumentReaderInfo
  readonly datasetId: string
  readonly resources: readonly ScientificDatasetResourceIdentity[]
}

export interface ScientificDocumentReaderInfo {
  readonly id: string
  readonly version: string
}

export interface ScientificDocument {
  readonly reader: ScientificDocumentReaderInfo
  readonly format: string
  readonly metadata: ScientificMetadataObject
  readonly datasets: readonly ScientificDatasetSummary[]
  openDataset(id: string, options?: Readonly<AbortOptions>): Promise<ScientificDataset>
  close?(): void | Promise<void>
  /** @internal What a report says about the arrays. */
  readonly note?: string
  /** @internal */
  readonly [asPicture]?: PictureOf | undefined
}

const datasetIdentities = new WeakMap<ScientificDataset, ScientificDatasetIdentity>()

export const createScientificDatasetIdentity = async (options: {
  readonly reader: ScientificDocumentReaderInfo
  readonly datasetId: string
  readonly resources: readonly Pick<ScientificResource, 'id' | 'source'>[]
}): Promise<ScientificDatasetIdentity> => {
  const reader = Object.freeze({
    id: normalizeReaderId(options.reader.id, 'Scientific dataset reader id'),
    version: requiredString(options.reader.version, 'Scientific dataset reader version'),
  })
  const datasetId = requiredString(options.datasetId, 'Scientific dataset id')
  const seen = new Set<string>()
  const resources: ScientificDatasetResourceIdentity[] = []
  for (const resource of options.resources) {
    const id = requiredString(resource.id, 'Scientific dataset resource id')
    if (seen.has(id)) throw invalidInput(`Scientific dataset repeats resource identity ${id}`)
    seen.add(id)
    resources.push(
      Object.freeze({
        id,
        identity: normalizeSourceIdentity(await getImageSourceIdentity(resource.source)),
      }),
    )
  }
  if (resources.length === 0) throw invalidInput('Scientific dataset identity requires a resource')
  resources.sort((left, right) => compareText(left.id, right.id))
  return Object.freeze({
    kind: 'scientific-dataset',
    reader,
    datasetId,
    resources: Object.freeze(resources),
  })
}

/** Attach a document-derived identity without changing the portable ScientificDataset shape. */
export const identifyScientificDataset = (
  dataset: ScientificDataset,
  identity: ScientificDatasetIdentity,
): ScientificDataset => {
  datasetIdentities.set(dataset, identity)
  return dataset
}

/** Return the reader-derived identity, or undefined for a synthetic/custom dataset. */
export const getScientificDatasetIdentity = (
  dataset: ScientificDataset,
): ScientificDatasetIdentity | undefined => datasetIdentities.get(dataset)

/** Attach each array to its container resource, even when its bytes come from a subrange. */
export interface ArrayDocumentEntry {
  readonly id: string
  readonly name: string
  readonly role?: ScientificDatasetRole
  readonly dataset: ScientificDataset
  readonly resources?: readonly Pick<ScientificResource, 'id' | 'source'>[]
}

export const arrayDocument = async (
  context: Readonly<ScientificOpenContext>,
  reader: ScientificReaderDescriptor,
  datasets: readonly ArrayDocumentEntry[],
  metadata: ScientificMetadataObject = {},
  close?: () => void | Promise<void>,
): Promise<ScientificDocument> => {
  const byId = new Map<string, ScientificDataset>()
  const summaries = []
  for (const { id, name, role, dataset, resources } of datasets) {
    throwIfAborted(context.signal)
    if (byId.has(id)) throw invalidInput(`Duplicate dataset ${id}`)
    const identity = await createScientificDatasetIdentity({
      reader,
      datasetId: id,
      resources: resources ?? [context.primary],
    })
    byId.set(id, identifyScientificDataset(dataset, identity))
    summaries.push(
      Object.freeze({
        id,
        name,
        ...(role ? { role } : {}),
        descriptor: dataset.descriptor,
        identity,
      }),
    )
  }
  return Object.freeze({
    reader: Object.freeze({ id: reader.id, version: reader.version }),
    format: reader.format,
    metadata: normalizeScientificMetadataObject(metadata),
    datasets: Object.freeze(summaries),
    async openDataset(id: string, options?: Readonly<AbortOptions>) {
      throwIfAborted(options?.signal ?? context.signal)
      const dataset = byId.get(id)
      if (!dataset) throw invalidInput(`Unknown ${reader.format} dataset ${id}`)
      return dataset
    },
    ...(close ? { close } : {}),
  })
}

/** Key of a reader for its variant that also reads coordinates, units and missing values. */
export const imageReader: unique symbol = Symbol('imageReader')

/** Executable reader code kept separate from its JSON-safe descriptor. */
export interface ScientificReader {
  /** @internal Advice for inspection reports. */
  readonly guide?: import('../inspect/discover.ts').ReaderGuide
  /** @internal Use all values for the preview range when they fit. */
  readonly fullRange?: boolean
  /** @internal Choose between the stored samples and the picture codec. */
  readonly openPicture?: (
    context: ScientificOpenContext,
    header: Uint8Array,
    state: import('../inspect/discover.ts').Discovery,
    open: () => Promise<ScientificDocument>,
    codec?: import('../codec.ts').ImageCodec,
  ) => Promise<import('../inspect/discover.ts').Opened>
  readonly descriptor: ScientificReaderDescriptor
  /**
   * Optional rejection test on the first 512 bytes (or the entire shorter file).
   * When the registry exceeds maxReaders, return false only for impossible inputs.
   * Treat the shared prefix as read-only. A match still requires a full probe.
   */
  matchesHeader?(prefix: Uint8Array): boolean
  probe(context: Readonly<ScientificOpenContext>): Promise<ScientificProbeResult>
  open(context: Readonly<ScientificOpenContext>): Promise<ScientificDocument>
  /** @internal */
  readonly [imageReader]?: (() => ScientificReader) | undefined
}

/** The reader as `inspect`, `openImage` and `convert` use it. */
export const forImages = (reader: ScientificReader): ScientificReader =>
  reader[imageReader]?.() ?? reader

export interface ScientificProbeStats {
  readonly readers: number
  readonly reads: number
  readonly bytes: number
  readonly companionResolutions: number
}

export interface ScientificReaderDetection {
  readonly reader: ScientificReaderDescriptor
  readonly confidence: number
  readonly reason?: string
  readonly stats: ScientificProbeStats
}

interface RegisteredReader {
  readonly descriptor: ScientificReaderDescriptor
  readonly implementation: ScientificReader
}

const optionalString = (value: unknown, label: string): string | undefined =>
  value === undefined ? undefined : requiredString(value, label)

const readerIdPattern = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._/-]*$/
const extensionPattern = /^[a-z0-9][a-z0-9+_-]*$/

const normalizeReaderId = (value: unknown, label: string): string => {
  const id = requiredString(value, label)
  if (!readerIdPattern.test(id)) {
    throw invalidInput(`${label} must be a lowercase namespaced identifier`)
  }
  return id
}

const normalizeStringHints = (
  value: unknown,
  label: string,
  validate: (entry: string) => boolean,
): readonly string[] => {
  if (!Array.isArray(value)) throw invalidInput(`${label} must be an array`)
  const output: string[] = []
  const seen = new Set<string>()
  for (let index = 0; index < value.length; index += 1) {
    const entry = requiredString(value[index], `${label}[${index}]`).toLowerCase()
    if (!validate(entry)) throw invalidInput(`${label}[${index}] is invalid`)
    if (seen.has(entry)) throw invalidInput(`${label} contains duplicate ${entry}`)
    seen.add(entry)
    output.push(entry)
  }
  return Object.freeze(output)
}

const normalizeReaderDescriptor = (value: ScientificReaderDescriptor): ScientificReaderDescriptor =>
  Object.freeze({
    id: normalizeReaderId(value.id, 'Scientific reader id'),
    version: requiredString(value.version, 'Scientific reader version'),
    format: requiredString(value.format, 'Scientific reader format'),
    extensions: normalizeStringHints(value.extensions, 'Scientific reader extensions', (entry) =>
      extensionPattern.test(entry),
    ),
    mediaTypes: normalizeStringHints(
      value.mediaTypes,
      'Scientific reader mediaTypes',
      (entry) => entry.includes('/') && !/\s/.test(entry),
    ),
    capabilities: normalizeScientificMetadataObject(value.capabilities),
  })

const normalizeResource = (value: ScientificResource, label: string): ScientificResource => {
  const id = requiredString(value.id, `${label}.id`)
  if (
    value.source === null ||
    typeof value.source !== 'object' ||
    !Number.isSafeInteger(value.source.size) ||
    value.source.size < 0 ||
    typeof value.source.read !== 'function'
  ) {
    throw invalidInput(`${label}.source must be an ImageSource with a valid size`)
  }
  const name = optionalString(value.name, `${label}.name`)
  const mediaType = optionalString(value.mediaType, `${label}.mediaType`)
  return Object.freeze({
    id,
    source: value.source,
    ...(name === undefined ? {} : { name }),
    ...(mediaType === undefined ? {} : { mediaType: mediaType.toLowerCase() }),
  })
}

export const resolveScientificProbeLimits = (
  options: ScientificProbeLimitOptions = {},
): Readonly<ScientificProbeLimits> =>
  Object.freeze({
    maxTotalBytes: positiveInteger(
      options.maxTotalBytes ?? defaultScientificProbeLimits.maxTotalBytes,
      'Scientific probe maxTotalBytes',
    ),
    maxTotalReads: positiveInteger(
      options.maxTotalReads ?? defaultScientificProbeLimits.maxTotalReads,
      'Scientific probe maxTotalReads',
    ),
    maxReaders: positiveInteger(
      options.maxReaders ?? defaultScientificProbeLimits.maxReaders,
      'Scientific probe maxReaders',
    ),
    maxReadBytes: positiveInteger(
      options.maxReadBytes ?? defaultScientificProbeLimits.maxReadBytes,
      'Scientific probe maxReadBytes',
    ),
    maxCompanionResolutions: positiveInteger(
      options.maxCompanionResolutions ?? defaultScientificProbeLimits.maxCompanionResolutions,
      'Scientific probe maxCompanionResolutions',
    ),
  })

class ScientificProbeBudget {
  readonly limits: Readonly<ScientificProbeLimits>
  #bytes = 0
  #reads = 0
  #readers = 0
  #companionResolutions = 0

  constructor(limits: Readonly<ScientificProbeLimits>) {
    this.limits = limits
  }

  admitReader(): void {
    if (this.#readers >= this.limits.maxReaders) {
      throw limitExceeded(`Scientific detection exceeds maxReaders ${this.limits.maxReaders}`)
    }
    this.#readers += 1
  }

  admitRead(size: number, offset: number, length: number): number {
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw invalidInput('Scientific probe read offset must be a non-negative safe integer')
    }
    if (!Number.isSafeInteger(length) || length < 0) {
      throw invalidInput('Scientific probe read length must be a non-negative safe integer')
    }
    if (length > this.limits.maxReadBytes) {
      throw limitExceeded(
        `Scientific probe read ${length} exceeds maxReadBytes ${this.limits.maxReadBytes}`,
      )
    }
    const bytes = offset >= size ? 0 : Math.min(length, size - offset)
    if (bytes === 0) return 0
    if (this.#reads >= this.limits.maxTotalReads) {
      throw limitExceeded(`Scientific detection exceeds maxTotalReads ${this.limits.maxTotalReads}`)
    }
    if (this.#bytes + bytes > this.limits.maxTotalBytes) {
      throw limitExceeded(`Scientific detection exceeds maxTotalBytes ${this.limits.maxTotalBytes}`)
    }
    this.#reads += 1
    this.#bytes += bytes
    return bytes
  }

  admitCompanionResolution(): void {
    if (this.#companionResolutions >= this.limits.maxCompanionResolutions) {
      throw limitExceeded(
        `Scientific detection exceeds maxCompanionResolutions ${this.limits.maxCompanionResolutions}`,
      )
    }
    this.#companionResolutions += 1
  }

  get stats(): ScientificProbeStats {
    return Object.freeze({
      readers: this.#readers,
      reads: this.#reads,
      bytes: this.#bytes,
      companionResolutions: this.#companionResolutions,
    })
  }
}

class ProbeLimitedSource implements ImageSource {
  readonly size: number
  readonly #source: ImageSource
  readonly #budget: ScientificProbeBudget
  readonly #signal: AbortSignal | undefined

  constructor(source: ImageSource, budget: ScientificProbeBudget, signal: AbortSignal | undefined) {
    this.#source = source
    this.#budget = budget
    this.#signal = signal
    this.size = source.size
  }

  [sourceSessionStart](): void {
    if (isSessionManagedSource(this.#source)) this.#source[sourceSessionStart]()
  }

  async [sourceSessionEnd](): Promise<void> {
    if (isSessionManagedSource(this.#source)) await this.#source[sourceSessionEnd]()
  }

  async read(
    offset: number,
    length: number,
    options: Readonly<ImageSourceReadOptions> = {},
  ): Promise<Uint8Array> {
    const signal = combineAbortSignals(this.#signal, options.signal)
    throwIfAborted(signal)
    const expectedBytes = this.#budget.admitRead(this.size, offset, length)
    const data = await this.#source.read(offset, length, {
      ...(signal === undefined ? {} : { signal }),
    })
    throwIfAborted(signal)
    if (data.byteLength !== expectedBytes) {
      throw invalidInput(
        `Scientific probe source returned ${data.byteLength} bytes for an admitted ${expectedBytes}-byte read`,
      )
    }
    return data
  }
}

const boundResource = (
  resource: ScientificResource,
  signal: AbortSignal | undefined,
  budget: ScientificProbeBudget | undefined,
  label: string,
): ScientificResource => {
  const normalized = normalizeResource(resource, label)
  const source =
    budget === undefined
      ? bindImageSourceSignal(normalized.source, signal)
      : new ProbeLimitedSource(normalized.source, budget, signal)
  return Object.freeze({ ...normalized, source })
}

const boundCompanions = (
  resolver: ScientificCompanionResolver | undefined,
  signal: AbortSignal | undefined,
  budget: ScientificProbeBudget | undefined,
): ScientificCompanionResolver | undefined => {
  if (resolver === undefined) return undefined
  return Object.freeze({
    storeContent: async () => (await resolver.storeContent?.()) ?? 'data',
    ...(resolver.folders && { folders: resolver.folders.bind(resolver) }),
    async resolve(
      request: Readonly<ScientificCompanionRequest>,
      options: Readonly<AbortOptions> = {},
    ): Promise<ScientificResource | undefined> {
      const normalizedRequest = normalizeScientificCompanionRequest(request)
      const combinedSignal = combineAbortSignals(signal, options.signal)
      throwIfAborted(combinedSignal)
      budget?.admitCompanionResolution()
      const resource = await resolver.resolve(normalizedRequest, {
        ...(combinedSignal === undefined ? {} : { signal: combinedSignal }),
      })
      throwIfAborted(combinedSignal)
      // A reader keeps the resource, so the signal of this one request must not end later reads.
      return resource === undefined
        ? undefined
        : boundResource(resource, signal, budget, 'Scientific companion resource')
    },
  })
}

const normalizeContext = (
  context: Readonly<ScientificOpenContext>,
  budget?: ScientificProbeBudget,
): ScientificOpenContext => {
  const readerId =
    context.readerId === undefined
      ? undefined
      : normalizeReaderId(context.readerId, 'Explicit scientific reader id')
  const readerVersion = optionalString(context.readerVersion, 'Explicit scientific reader version')
  if (readerVersion !== undefined && readerId === undefined) {
    throw invalidInput('Scientific readerVersion requires readerId')
  }
  const probeLimits = resolveScientificProbeLimits(context.probeLimits)
  const companions = boundCompanions(context.companions, context.signal, budget)
  return Object.freeze({
    primary: boundResource(context.primary, context.signal, budget, 'Scientific primary resource'),
    ...(companions === undefined ? {} : { companions }),
    ...(readerId === undefined ? {} : { readerId }),
    ...(readerVersion === undefined ? {} : { readerVersion }),
    probeLimits,
    ...(context.hdf5ChunkCacheBytes === undefined
      ? {}
      : { hdf5ChunkCacheBytes: context.hdf5ChunkCacheBytes }),
    ...(context.embeddedCodecs ? { embeddedCodecs: context.embeddedCodecs } : {}),
    ...(context.signal === undefined ? {} : { signal: context.signal }),
    ...(context.evidence === undefined ? {} : { evidence: context.evidence }),
  })
}

const normalizeProbeResult = (
  value: ScientificProbeResult,
  descriptor: ScientificReaderDescriptor,
): ScientificProbeResult => {
  if (!Number.isFinite(value.confidence) || value.confidence < 0 || value.confidence > 1) {
    throw invalidInput(
      `Scientific reader ${descriptor.id}@${descriptor.version} returned confidence outside 0..1`,
    )
  }
  const reason = optionalString(
    value.reason,
    `Scientific reader ${descriptor.id}@${descriptor.version} probe reason`,
  )
  return Object.freeze({
    confidence: value.confidence,
    ...(reason === undefined ? {} : { reason }),
  })
}

const readerKey = (descriptor: ScientificReaderDescriptor): string =>
  `${descriptor.id}\0${descriptor.version}`

export class ScientificReaderRegistry {
  readonly #readers: readonly RegisteredReader[]
  readonly #descriptors: readonly ScientificReaderDescriptor[]

  constructor(readers: Iterable<ScientificReader>) {
    const registered: RegisteredReader[] = []
    const seen = new Set<string>()
    for (const implementation of readers) {
      if (
        implementation === null ||
        typeof implementation !== 'object' ||
        typeof implementation.probe !== 'function' ||
        (implementation.matchesHeader !== undefined &&
          typeof implementation.matchesHeader !== 'function') ||
        typeof implementation.open !== 'function'
      ) {
        throw invalidInput('Scientific reader implementation is invalid')
      }
      const descriptor = normalizeReaderDescriptor(implementation.descriptor)
      const key = readerKey(descriptor)
      if (seen.has(key)) {
        throw invalidInput(`Duplicate scientific reader ${descriptor.id}@${descriptor.version}`)
      }
      seen.add(key)
      registered.push(Object.freeze({ descriptor, implementation }))
    }
    this.#readers = Object.freeze(registered)
    this.#descriptors = Object.freeze(registered.map(({ descriptor }) => descriptor))
  }

  /** Frozen JSON-safe descriptors in deterministic registration order. */
  get descriptors(): readonly ScientificReaderDescriptor[] {
    return this.#descriptors
  }

  #explicitReader(context: Readonly<ScientificOpenContext>): RegisteredReader | undefined {
    if (context.readerId === undefined) return undefined
    const matches = this.#readers.filter(
      ({ descriptor }) =>
        descriptor.id === context.readerId &&
        (context.readerVersion === undefined || descriptor.version === context.readerVersion),
    )
    if (matches.length === 0) {
      throw unsupportedFormat(
        `Scientific reader ${context.readerId}${context.readerVersion === undefined ? '' : `@${context.readerVersion}`} is not registered`,
      )
    }
    if (matches.length > 1) {
      throw invalidInput(
        `Scientific reader ${context.readerId} has multiple registered versions; select readerVersion`,
      )
    }
    return matches[0]
  }

  async #detectImplementation(context: Readonly<ScientificOpenContext>): Promise<{
    readonly registered: RegisteredReader
    readonly detection: ScientificReaderDetection
  }> {
    const normalized = normalizeContext(context)
    const explicit = this.#explicitReader(normalized)
    if (explicit !== undefined) {
      return Object.freeze({
        registered: explicit,
        detection: Object.freeze({
          reader: explicit.descriptor,
          confidence: 1,
          reason: 'Explicit reader selection',
          stats: Object.freeze({ readers: 0, reads: 0, bytes: 0, companionResolutions: 0 }),
        }),
      })
    }
    if (this.#readers.length === 0) throw unsupportedFormat('No scientific readers are registered')
    const limits = resolveScientificProbeLimits(normalized.probeLimits)
    const budget = new ScientificProbeBudget(limits)
    const probeContext = normalizeContext(normalized, budget)
    const results: {
      readonly registered: RegisteredReader
      readonly result: ScientificProbeResult
    }[] = []
    let cutOff: ImageError | undefined
    await withSourceSession(probeContext.primary.source, async () => {
      let candidates = this.#readers
      if (candidates.length > limits.maxReaders) {
        const required = candidates.filter(({ implementation }) => !implementation.matchesHeader)
        if (required.length <= limits.maxReaders) {
          const source = probeContext.primary.source
          const prefix = await readExactly(source, 0, Math.min(source.size, 512), probeContext)
          candidates = candidates.filter(
            ({ implementation }) => implementation.matchesHeader?.(prefix) !== false,
          )
        }
        if (candidates.length > limits.maxReaders) {
          throw limitExceeded(
            `Scientific detection requires ${candidates.length} reader probes; maxReaders is ${limits.maxReaders}`,
          )
        }
      }
      for (const registered of candidates) {
        throwIfAborted(probeContext.signal)
        budget.admitReader()
        try {
          const result = normalizeProbeResult(
            await registered.implementation.probe(probeContext),
            registered.descriptor,
          )
          results.push(Object.freeze({ registered, result }))
        } catch (error) {
          // The first bytes of a DICOM file can hold a TIFF header that leads nowhere.
          if (!(error instanceof ImageError) || error.code !== 'TRUNCATED_INPUT') throw error
          cutOff ??= error
        }
      }
    })
    let top = 0
    for (const { result } of results) top = Math.max(top, result.confidence)
    // Only a reader that is sure makes up for the one that found the end of the file too early.
    if (cutOff && top < 0.9) throw cutOff
    if (top === 0) throw unsupportedFormat('No registered scientific reader matched the resource')
    const matches = results.filter(({ result }) => result.confidence === top)
    if (matches.length !== 1) {
      const names = matches
        .map(({ registered }) => `${registered.descriptor.id}@${registered.descriptor.version}`)
        .join(', ')
      throw unsupportedFormat(
        `Scientific reader detection is ambiguous at confidence ${top}: ${names}`,
      )
    }
    const match = matches[0]
    if (match === undefined) throw unsupportedFormat('No registered scientific reader matched')
    return Object.freeze({
      registered: match.registered,
      detection: Object.freeze({
        reader: match.registered.descriptor,
        confidence: match.result.confidence,
        ...(match.result.reason === undefined ? {} : { reason: match.result.reason }),
        stats: budget.stats,
      }),
    })
  }

  async detect(context: Readonly<ScientificOpenContext>): Promise<ScientificReaderDetection> {
    const evidence = context.evidence?.child('scientific-reader-detection')
    evidence?.operation({ operationId: 'scientific-reader-detection', phase: 'start' })
    try {
      const detection = (await this.#detectImplementation(context)).detection
      evidence?.operation({
        operationId: 'scientific-reader-selection',
        phase: 'complete',
        detail: `${detection.reader.id}@${detection.reader.version}`,
      })
      evidence?.operation({ operationId: 'scientific-reader-detection', phase: 'complete' })
      return detection
    } catch (error) {
      if (context.signal?.aborted === true) {
        evidence?.cancellation('scientific-reader-detection')
        evidence?.operation({ operationId: 'scientific-reader-detection', phase: 'cancelled' })
      } else {
        evidence?.operation({
          operationId: 'scientific-reader-detection',
          phase: 'failed',
          failureCode: failureCode(error),
        })
      }
      checkHost(error)
      throw error
    }
  }

  async open(context: Readonly<ScientificOpenContext>): Promise<ScientificDocument> {
    const evidence = context.evidence?.child('scientific-document-open')
    evidence?.operation({ operationId: 'scientific-reader-detection', phase: 'start' })
    try {
      const selected = await this.#detectImplementation(context)
      evidence?.operation({
        operationId: 'scientific-reader-selection',
        phase: 'complete',
        detail: `${selected.registered.descriptor.id}@${selected.registered.descriptor.version}`,
      })
      evidence?.operation({ operationId: 'scientific-reader-detection', phase: 'complete' })
      const openContext = normalizeContext({
        ...context,
        readerId: selected.registered.descriptor.id,
        readerVersion: selected.registered.descriptor.version,
      })
      throwIfAborted(openContext.signal)
      evidence?.operation({ operationId: 'scientific-document-open', phase: 'start' })
      const document = await withSourceSession(openContext.primary.source, () =>
        selected.registered.implementation.open(openContext),
      )
      evidence?.operation({ operationId: 'scientific-document-open', phase: 'complete' })
      if (evidence === undefined) return document
      const { evidenceDocument } = await import('./evidence-document.ts')
      return evidenceDocument(document, openContext.primary.source, evidence)
    } catch (error) {
      if (context.signal?.aborted === true) {
        evidence?.cancellation('scientific-document-open')
        evidence?.operation({ operationId: 'scientific-document-open', phase: 'cancelled' })
      } else {
        evidence?.operation({
          operationId: 'scientific-document-open',
          phase: 'failed',
          failureCode: failureCode(error),
        })
      }
      checkHost(error)
      throw error
    }
  }
}
