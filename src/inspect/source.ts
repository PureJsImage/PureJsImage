import { throwIfAborted } from '../abort.ts'
import type { ReadMeter } from '../analysis/measurements/source.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import { resolveLimits } from '../limits.ts'
import {
  normalizeScientificCompanionRequest,
  normalizeScientificRelativeName,
  type ScientificCompanionResolver,
  type ScientificResource,
} from '../scientific/reader.ts'
import {
  bindImageSourceSignal,
  createImageSource,
  type ImageInput,
  type ImageSource,
  readLength,
} from '../source.ts'
import type { InspectionOptions, NamedInput } from './types.ts'

const inputLimits = resolveLimits({ maxInputBytes: Number.MAX_SAFE_INTEGER })
export const discoveryBytes = 2048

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
  }
  return { names, resolver }
}

/** Share the discovery prefix with all probes, without read-ahead on later small regions. */
export async function discoverySource(source: ImageSource, signal?: AbortSignal) {
  const header = Uint8Array.from(
    await source.read(0, Math.min(discoveryBytes, source.size), signal ? { signal } : {}),
  )
  const shared: ImageSource = {
    size: source.size,
    async read(offset, length, options) {
      throwIfAborted(options?.signal)
      const end = offset + readLength(source.size, offset, length)
      return end <= header.length
        ? header.subarray(offset, end)
        : source.read(offset, length, options)
    },
  }
  return { header, shared }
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
