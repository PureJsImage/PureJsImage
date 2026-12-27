import { type AbortOptions, combineAbortSignals, throwIfAborted } from '../abort.ts'
import { ReadMeter } from '../analysis/measurements/source.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { resolveLimits } from '../limits.ts'
import {
  foldersIn,
  normalizeScientificCompanionRequest,
  normalizeScientificRelativeName,
  storeContentOf,
} from '../scientific/names.ts'
import type { ScientificCompanionResolver, ScientificResource } from '../scientific/reader.ts'
import {
  bindImageSourceSignal,
  createImageSource,
  type ImageInput,
  type ImageSource,
  openFile,
  readLength,
  sameSourceBuffers,
} from '../source.ts'
import type { InspectionSession } from './session.ts'
import type { InspectionOptions, NamedInput } from './types.ts'

// Only a local path can suggest a different file after discovery fails.
export const mainFileHint = Symbol('mainFileHint')
export interface LocalCompanions extends ScientificCompanionResolver {
  [mainFileHint]?(missingData: boolean): Promise<string | undefined>
}

const inputLimits = resolveLimits({ maxInputBytes: Number.MAX_SAFE_INTEGER })
export const discoveryBytes = 2048

function urlName(url: URL) {
  const segment = url.pathname.slice(url.pathname.lastIndexOf('/') + 1)
  if (!segment) return
  try {
    // Decoding a suffix must not turn the detection hint into a path.
    return decodeURIComponent(segment).replace(/[/\\:\p{Cc}]/gu, '_')
  } catch {
    return segment
  }
}

class ChangedSource extends ImageError {
  override name = 'ChangedSource'
}

// Fetch errors and their causes can include the request URL. Only forward known diagnostics.
function httpError(error: unknown, size?: number) {
  const message = error instanceof ImageError ? error.message : ''
  const status = message.match(/returned status (\d{3})$/u)?.[1]
  if (
    message.startsWith('HTTP size probe') ||
    message.startsWith('HTTP range response is missing a valid Content-Range')
  )
    return invalidInput(
      'Could not read the file size. The server may need to expose Content-Range through Access-Control-Expose-Headers. Try downloading the file first.',
    )
  if (status === '200' || status === '416')
    return invalidInput(
      'The server did not provide usable HTTP byte ranges. Download the file first.',
    )
  if (status) return invalidInput(`The HTTP request returned status ${status}.`)
  if (/^HTTP range source (etag|last-modified|x-amz-version-id|size) changed/u.test(message))
    return new ChangedSource('INVALID_INPUT', message)
  // A shorter final block fails range validation before HttpRangeSource compares sizes.
  const total = message.match(
    /^HTTP range response bytes \d+-\d+\/(\d+) does not match requested bytes/u,
  )?.[1]
  if (size !== undefined && total && Number(total) !== size)
    return new ChangedSource('INVALID_INPUT', 'HTTP range source size changed during reading')
  return invalidInput('Could not read the HTTP source. Check access or download the file first.')
}

function isUrl(input: ImageInput | URL): input is URL {
  return typeof URL === 'function' && input instanceof URL
}

export async function inspectionInput<T extends InspectionOptions>(
  input: ImageInput | URL,
  options: T,
) {
  if (!isUrl(input)) return { input, options }
  const remote = await httpInput(input, options)
  return remote.reader()
}

async function httpInput<T extends InspectionOptions>(input: URL, options: T) {
  throwIfAborted(options.signal)
  const url = new URL(input.href)
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw invalidInput(
      'Use an HTTP or HTTPS URL. For a local file pass a File, or its path in Node.js.',
    )
  if (url.username || url.password) throw invalidInput('Use a URL without embedded credentials')
  const name = options.name ?? urlName(url)
  const { HttpRangeSource } = await import('../sources/http-range.ts')
  const remote = await HttpRangeSource.open(url, {
    allowHeadSizeFallback: true,
    ...(options.signal ? { openSignal: options.signal } : {}),
  }).catch((error: unknown) => {
    throwIfAborted(options.signal)
    throw httpError(error)
  })
  const changed = new AbortController()
  const lifetime = combineAbortSignals(changed.signal, options.signal)
  // Reader probes can swallow errors. Abort that reader on any failed range, but keep
  // the original HTTP cache and validators across retries unless the file changed.
  function reader() {
    const failed = new AbortController()
    const signal = combineAbortSignals(failed.signal, lifetime)
    const source: ImageSource = {
      ...sameSourceBuffers(remote),
      size: remote.size,
      async read(offset, length, readOptions) {
        try {
          return await remote.read(offset, length, readOptions)
        } catch (error) {
          throwIfAborted(readOptions?.signal)
          const failure = httpError(error, remote.size)
          if (failure instanceof ChangedSource) changed.abort(failure)
          failed.abort(failure)
          throw failure
        }
      },
    }
    return { input: source, options: { ...options, signal, ...(name ? { name } : {}) }, failed }
  }
  return { lifetime, reader }
}

export async function openUrlSession(
  url: URL,
  options: InspectionOptions,
  open: (input: ImageSource, options: InspectionOptions) => Promise<InspectionSession>,
): Promise<InspectionSession> {
  const { lifetime, reader } = await httpInput(url, options)
  async function openReader(create: typeof reader, signal?: AbortSignal) {
    throwIfAborted(signal)
    const source = create()
    // Only the operation that triggered a reopen can cancel that metadata read.
    const cancel = () => source.failed.abort(signal?.reason)
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      const session = await open(source.input, source.options)
      return { session, signal: source.options.signal, create }
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
  }
  let active: Awaited<ReturnType<typeof openReader>> | undefined = await openReader(reader)
  let busy = false
  async function run<T>(
    signal: AbortSignal | undefined,
    operation: (session: InspectionSession) => Promise<T>,
  ) {
    if (!active) throw invalidInput('Inspection is closed')
    if (busy) throw invalidInput('Inspection is busy')
    throwIfAborted(lifetime)
    throwIfAborted(signal)
    busy = true
    try {
      if (active.signal.aborted) {
        // A reader may cache a rejected promise or an incomplete dataset.
        await active.session.close()
        active = await openReader(active.create, signal)
      }
      return await operation(active.session)
    } finally {
      busy = false
    }
  }
  const session: InspectionSession = {
    inspection: active.session.inspection,
    preview(options) {
      return run(options?.signal, (current) => current.preview(options))
    },
    readPoint(options) {
      return run(options.signal, (current) => current.readPoint(options))
    },
    extract(options) {
      return run(options?.signal, (current) => current.extract(options))
    },
    async close() {
      if (!active) return
      if (busy) throw invalidInput('Inspection is busy')
      const { session } = active
      active = undefined
      await session.close()
    },
  }
  return Object.freeze(session)
}

export function relativeName(name: string) {
  const normalized = normalizeScientificRelativeName(name)
  if (
    normalized.length > 1024 ||
    normalized.split('/').length > 64 ||
    /[\p{Cc}:]/u.test(normalized)
  )
    throw invalidInput('Expected a short, portable relative file name')
  return normalized
}

export function namedInput(file: File | NamedInput): NamedInput {
  if ('input' in file) return { name: relativeName(file.name), input: file.input }
  return { name: relativeName(file.webkitRelativePath || file.name), input: file }
}

export function sourceFor(input: ImageInput, signal?: AbortSignal) {
  // Both runtimes share one set of types, so a path can get here without a type error.
  if (typeof input === 'string')
    throw invalidInput(
      /^https?:/iu.test(input)
        ? 'Pass new URL(...) for an HTTP or HTTPS URL.'
        : 'A browser cannot open a path. Pass a File, Blob, Uint8Array or URL.',
    )
  return createImageSource(input, inputLimits, {
    buffering: 'none',
    ...(signal ? { signal } : {}),
  })
}

export function companionSet(files: InspectionOptions['companions']) {
  const names: string[] = []
  if (files && 'resolve' in files) return { names, resolver: files }
  if (files && files.length > 8192) throw limitExceeded('Select at most 8192 companions')
  const byName = new Map<string, ImageInput>()
  for (const file of files ?? []) {
    const { name, input } = namedInput(file)
    if (byName.has(name)) throw invalidInput('Duplicate companion name is ambiguous')
    byName.set(name, input)
    names.push(name)
  }
  const resolver: ScientificCompanionResolver = {
    async resolve(request, options) {
      const name = request.kind === 'relative-name' ? request.name : request.relativeName
      if (!name) return
      const input = byName.get(name)
      if (input) return { name, id: name, source: await sourceFor(input, options?.signal) }
    },
    storeContent: async () => storeContentOf(names, 'not-supplied'),
    folders: async (path) => foldersIn(names, path),
  }
  return { names, resolver }
}

/** Each format check and the reader that opens the file ask for the same directory. */
const rememberedReads = 8
const rememberedBytes = 4096

/**
 * Share the prefix and the first small reads behind it with all probes and the reader, without
 * read-ahead on later small regions.
 */
export async function discoverySource(source: ImageSource, signal?: AbortSignal) {
  const header = Uint8Array.from(
    await source.read(0, Math.min(discoveryBytes, source.size), signal ? { signal } : {}),
  )
  const known = [{ start: 0, bytes: header }]
  const shared: ImageSource & { readonly [openFile]: object } = {
    ...sameSourceBuffers(source),
    [openFile]: {},
    size: source.size,
    async read(offset, length, options) {
      throwIfAborted(options?.signal)
      const end = offset + readLength(source.size, offset, length)
      for (const { start, bytes } of known)
        if (offset >= start && end <= start + bytes.length)
          return bytes.subarray(offset - start, end - start)
      const bytes = await source.read(offset, length, options)
      if (end - offset <= rememberedBytes && known.length <= rememberedReads)
        known.push({ start: offset, bytes: Uint8Array.from(bytes) })
      return bytes
    },
  }
  return { header, shared }
}

/** The read meter of one session. It can also tell which bytes each read asks for. */
export class SessionMeter extends ReadMeter {
  observe: ((source: ImageSource, offset: number, length: number) => void) | undefined

  /** Charge borrowed samples without retaining them as file ranges in the tile cache. */
  async band(data: Uint8Array) {
    const source = super.measure({ size: data.byteLength, read: async () => data })
    await source.read(0, data.byteLength)
  }

  override measure(source: ImageSource): ImageSource {
    const measured = super.measure(source)
    return Object.freeze({
      ...sameSourceBuffers(source),
      size: measured.size,
      read: (offset: number, length: number, options?: AbortOptions) => {
        this.observe?.(source, offset, length)
        return measured.read(offset, length, options)
      },
    })
  }
}

/** Share a single read budget across the primary and all discovered members. */
export function meteredCompanions(
  resolver: ScientificCompanionResolver,
  meter: ReadMeter,
  resources: Map<string, { role: string; byteLength: number }>,
  signal?: AbortSignal,
): ScientificCompanionResolver {
  const resolved = new Map<string, ScientificResource | undefined>()
  let resolutions = 0
  return {
    storeContent: async () => (await resolver.storeContent?.()) ?? 'data',
    ...(resolver.folders && { folders: resolver.folders.bind(resolver) }),
    async resolve(raw, options) {
      throwIfAborted(signal)
      const request = normalizeScientificCompanionRequest(raw)
      const role = request.kind === 'role' ? request.role : 'companion'
      const key = JSON.stringify(request)
      if (resolved.has(key)) return resolved.get(key)
      if (++resolutions > 8192) throw limitExceeded('Too many companion requests')
      const resource = await resolver.resolve(request, options)
      throwIfAborted(signal)
      const result = resource && {
        ...resource,
        source: meter.measure(bindImageSourceSignal(resource.source, signal)),
      }
      resolved.set(key, result)
      if (result)
        resources.set(result.id, {
          role: /^(?:data|header|image|index|binary|metadata|ibd|chunk|companion)$/u.test(role)
            ? role
            : 'companion',
          byteLength: result.source.size,
        })
      return result
    },
  }
}
