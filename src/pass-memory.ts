import { ImageError, invalidInput, limitExceeded } from './errors.ts'
import type { WorkingMemoryBuffer } from './working-memory.ts'

export function passBytes(buffers: readonly WorkingMemoryBuffer[]) {
  let bytes = 0
  for (const buffer of buffers) {
    bytes += buffer.bytes
    if (buffer.bytes < 0 || !Number.isSafeInteger(bytes))
      throw limitExceeded('Working memory bound exceeds safe integer range')
  }
  return bytes
}

/** Check the whole job before opening its first sink. */
export function requireMemory(required: number, allowed: number) {
  if (!Number.isSafeInteger(allowed) || allowed < 1) throw invalidInput('Invalid maxManagedBytes')
  if (!Number.isSafeInteger(required) || required < 1 || required > allowed)
    throw new ImageError(
      'LIMIT_EXCEEDED',
      `The job needs ${required} bytes, above maxManagedBytes (${allowed}).`,
      {
        details: {
          stage: 'plan',
          limit: 'maxManagedBytes',
          unit: 'bytes',
          allowed,
          required,
          bytesWritten: 0,
        },
      },
    )
}

type Kind = WorkingMemoryBuffer['kind']
type Charge<K extends Kind> = { readonly kind: K; readonly bytes: number }

/** Resolve the ordinary output first. Reuse a reader token only for the same
 * source, frame, damage policy, sample layout and color conversion. Reuse
 * a charge object only when the corresponding storage is actually shared. */
export interface OutputContract<K extends Kind = Kind> {
  readonly name: string
  readonly destination: 'sink' | 'collect'
  readonly reader: object
  readonly batchBytes: number
  readonly retainedBytes: number
  /** Earlier axes if the executor uses the process cache instead of local filters. */
  readonly retainedFilters?: number
  readonly buffers: readonly Charge<K>[]
}

function measure<K extends Kind>(
  items: readonly OutputContract<K>[],
  previous: number,
  filters: number,
) {
  const buffers: (Charge<K | 'previous-outputs' | 'previous-filters'> & {
    readonly outputs: readonly string[]
  })[] = []
  if (previous)
    buffers.push(
      Object.freeze({ kind: 'previous-outputs', bytes: previous, outputs: Object.freeze([]) }),
    )
  if (filters)
    buffers.push(
      Object.freeze({ kind: 'previous-filters', bytes: filters, outputs: Object.freeze([]) }),
    )
  const owners = new Map<Charge<K>, string[]>()
  for (const item of items)
    for (const charge of item.buffers) {
      // Writers and staged files are private even when the settings match.
      if (charge.kind === 'collection' || charge.kind === 'encoder' || charge.kind === 'trials') {
        owners.set({ ...charge }, [item.name])
        continue
      }
      const names = owners.get(charge)
      if (names) names.push(item.name)
      else owners.set(charge, [item.name])
    }
  for (const [{ kind, bytes }, outputs] of owners)
    buffers.push(Object.freeze({ kind, bytes, outputs: Object.freeze(outputs) }))
  return { buffers: Object.freeze(buffers), requiredBytes: passBytes(buffers) }
}

interface Choice {
  readonly end: number
  readonly count: number
  readonly peak: number
}

// Earlier results occupy the same bytes at each cut however we got there.
// Compare at most eight next passes per cut. On failure report the lowest
// possible peak, so the caller can retry with exactly that much memory.
export function planPasses<K extends Kind>(
  outputs: readonly OutputContract<K>[],
  limit: number,
  maxBatchBytes = Number.MAX_SAFE_INTEGER,
) {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    !Number.isSafeInteger(maxBatchBytes) ||
    maxBatchBytes < 1
  )
    throw invalidInput('Invalid pass limit')
  const retained: number[] = []
  const filters: number[] = []
  let cached = 0
  let previous = 0
  const names = new Set<string>()
  for (const item of outputs) {
    if (
      !item.name ||
      names.has(item.name) ||
      !item.buffers.length ||
      !Number.isSafeInteger(item.batchBytes) ||
      item.batchBytes < 0 ||
      !Number.isSafeInteger(item.retainedFilters ?? 0) ||
      (item.retainedFilters ?? 0) < 0 ||
      !Number.isSafeInteger(item.retainedBytes) ||
      item.retainedBytes < 0 ||
      (item.destination === 'sink' && item.retainedBytes !== 0) ||
      (item.destination === 'collect' && item.retainedBytes === 0)
    )
      throw invalidInput('Incomplete output memory contract')
    names.add(item.name)
    filters.push(cached)
    cached += item.retainedFilters ?? 0
    retained.push(previous)
    previous += item.retainedBytes
    if (!Number.isSafeInteger(previous + cached))
      throw limitExceeded('Retained outputs exceed safe integer range')
  }
  const best: Choice[] = []
  best[outputs.length] = { end: outputs.length, count: 0, peak: previous }
  for (let start = outputs.length - 1; start >= 0; start--) {
    let batch = 0
    for (let end = start + 1; end <= Math.min(start + 8, outputs.length); end++) {
      const next = outputs[end - 1]
      const tail = best[end]
      if (!next || !tail || next.reader !== outputs[start]?.reader) break
      batch += next.batchBytes
      if (end > start + 1 && batch > maxBatchBytes) break
      const pass = measure(outputs.slice(start, end), retained[start] ?? 0, filters[start] ?? 0)
      const peak = Math.max(pass.requiredBytes, tail.peak)
      const count = tail.count + 1
      const before = best[start]
      if (
        !before ||
        (peak <= limit && before.peak <= limit
          ? count < before.count || (count === before.count && peak <= before.peak)
          : peak < before.peak || (peak === before.peak && count <= before.count))
      )
        best[start] = { end, count, peak }
    }
  }
  const peak = best[0]?.peak ?? 0
  const passes = []
  for (let start = 0; start < outputs.length; ) {
    const choice = best[start]
    if (!choice) throw invalidInput('Missing output pass')
    const { end } = choice
    const items = outputs.slice(start, end)
    const pass = measure(items, retained[start] ?? 0, filters[start] ?? 0)
    passes.push({ ...pass, start, end, outputs: items.map((item) => item.name) })
    start = end
  }
  return { passes, peak, fits: peak <= limit }
}
