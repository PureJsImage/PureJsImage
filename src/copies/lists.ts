import { throwIfAborted } from '../abort.ts'
import { crc32 } from '../codecs/crc32.ts'
import { ImageError } from '../errors.ts'
import { savedEncoder } from '../host-globals.ts'
import { type Features, pop } from '../locate/features.ts'
import { IncrementalSha256 } from '../source-identity.ts'
import type { Entry } from './types.ts'

// Two independent sets of 16 tests select lists. A further 64 tests
// distinguish corners within a list. Only locate can confirm a match.
const buckets = 131072
const stride = 12
const maximum = 4096
export const capacity = 1 << 20
export interface Store {
  size: number
  read(offset: number, size: number, buffer?: Uint8Array): Promise<Uint8Array>
  write(offset: number, bytes: Uint8Array): Promise<void>
  sync(): Promise<void>
  truncate?(size: number): Promise<void>
}
export interface Part {
  start: number
  end: number
  crc: number
  length: number
  level: number
}

export class DamagedIndex extends ImageError {}
export function damaged(): never {
  throw new DamagedIndex('INVALID_INPUT', 'The copies index is damaged. Build it again.')
}

function words(bytes: Uint8Array) {
  const aligned = bytes.byteOffset % 4 ? Uint8Array.from(bytes) : bytes
  return new Uint32Array(aligned.buffer, aligned.byteOffset, aligned.length / 4)
}

function keys(bits: Uint32Array, i: number, t: number) {
  return (Number(bits[i + t]) & 65535) + t * 65536
}

async function finish(store: Store, start: number, table: Uint32Array, level: number) {
  const end = store.size
  let index = table
  if (end - start < 600000) {
    const sparse = new Uint32Array(((end - start) / stride) * 3)
    let n = 0
    for (let k = 0; k < buckets; k++) {
      if (table[k] === table[k + 1]) continue
      sparse[n++] = k
      sparse[n++] = Number(table[k + 1])
      sparse[n++] = Number(table[buckets + 1 + k])
    }
    index = sparse.subarray(0, n)
  }
  const bytes = new Uint8Array(index.buffer, 0, index.byteLength)
  await store.write(end, bytes)
  return { start, end, length: bytes.length, crc: crc32(bytes), level }
}

export async function buildPart(store: Store, items: Map<number, Uint32Array>) {
  const table = new Uint32Array(buckets * 2 + 1)
  let count = 0
  for (const data of items.values()) {
    count += data.length / 2
    for (let i = 0; i < data.length; i += 4)
      for (let t = 0; t < 2; t++) {
        const k = keys(data, i, t)
        table[k] = Number(table[k]) + 1
      }
  }
  let sum = 0
  for (let i = 0; i <= buckets; i++) {
    sum += Number(table[i])
    table[i] = sum
  }
  const records = new Uint32Array(count * 3)
  for (const [id, data] of items)
    for (let i = 0; i < data.length; i += 4)
      for (let t = 0; t < 2; t++) {
        const k = keys(data, i, t)
        const pos = Number(table[k]) - 1
        table[k] = pos
        records[pos * 3] = id
        records[pos * 3 + 1] = Number(data[i + 2])
        records[pos * 3 + 2] = Number(data[i + 3])
      }
  const bytes = new Uint8Array(records.buffer)
  for (let k = 0; k < buckets; k++)
    if (table[k] !== table[k + 1])
      table[buckets + 1 + k] = crc32(
        bytes.subarray(Number(table[k]) * stride, Number(table[k + 1]) * stride),
      )
  const start = store.size
  await store.write(start, bytes)
  return finish(store, start, table, 0)
}

async function directory(store: Store, part: Part) {
  const length = part.length
  if (length > 1800000 || length % 4) damaged()
  const bytes = await store.read(part.end, length)
  if (crc32(bytes) !== part.crc) damaged()
  let table = words(bytes)
  if (length !== (buckets * 2 + 1) * 4) {
    if (table.length % 3) damaged()
    const sparse = table
    table = new Uint32Array(buckets * 2 + 1)
    let i = 0
    for (let k = 0; k < buckets; k++) {
      table[k + 1] = Number(table[k])
      if (sparse[i] === k) {
        table[k + 1] = Number(sparse[i + 1])
        table[buckets + 1 + k] = Number(sparse[i + 2])
        i += 3
      }
    }
    if (i !== sparse.length) damaged()
  }
  if (table[0] || Number(table[buckets]) * stride !== part.end - part.start) damaged()
  for (let k = 0; k < buckets; k++) if (Number(table[k]) > Number(table[k + 1])) damaged()
  return table
}

function check(table: Uint32Array, k: number, list: Uint8Array) {
  if (crc32(list) !== table[buckets + 1 + k]) damaged()
}

// Merge in ranges of adjacent lists. The output and each input window
// fit in a few MiB even when the part itself exceeds 4 GiB.
export async function mergeParts(store: Store, parts: Part[]) {
  const inputs = await Promise.all(
    parts.map(async (p) => ({ p, table: await directory(store, p) })),
  )
  const start = store.size
  const table = new Uint32Array(buckets * 2 + 1)
  let total = 0
  for (let first = 0; first < buckets; ) {
    let last = first
    let count = 0
    while (last < buckets && count < 200000) {
      for (const { table: t } of inputs) count += Number(t[last + 1]) - Number(t[last])
      last++
    }
    if (count > 2500000) damaged()
    const buffer = new Uint8Array(count * stride)
    const data = await Promise.all(
      inputs.map(({ p, table: t }) =>
        store.read(
          p.start + Number(t[first]) * stride,
          (Number(t[last]) - Number(t[first])) * stride,
        ),
      ),
    )
    let pos = 0
    for (let k = first; k < last; k++) {
      const begin = pos
      for (const [i, { table: t }] of inputs.entries()) {
        const base = Number(t[first])
        if (t[k] === t[k + 1]) continue
        const list = data[i]?.subarray(
          (Number(t[k]) - base) * stride,
          (Number(t[k + 1]) - base) * stride,
        )
        if (!list) damaged()
        check(t, k, list)
        buffer.set(list, pos)
        pos += list.length
      }
      if (pos !== begin) table[buckets + 1 + k] = crc32(buffer.subarray(begin, pos))
      table[k + 1] = total + pos / stride
    }
    await store.write(store.size, buffer)
    total += count
    first = last
  }
  return finish(store, start, table, (parts[0]?.level ?? 0) + 1)
}

export async function addPart(store: Store, parts: Part[], item: Part) {
  parts.push(item)
  while (parts.length >= 8) {
    const tail = parts.slice(-8)
    if (tail.some((p) => p.level !== tail[0]?.level)) break
    parts.splice(-8, 8, await mergeParts(store, tail))
  }
}

// Use the same lists for byte and sample digests and four bands of the
// whole picture hash. Verify the full digest before claiming equality.
export function signatures({ digest, pixels, hash, facts }: Entry) {
  // Parsing the suffix as hex stops at '#'. Every two-digit page number
  // in the same file would then get the votes of an exact copy.
  if (facts.format === 'PDF' && facts.reduced) {
    const key = new IncrementalSha256()
    key.update(savedEncoder().encode(digest))
    digest = key.digest()
  }
  const data = new Uint32Array(16)
  for (const [i, key] of [digest, pixels, hash, hash].entries()) {
    if (!key) continue
    const a = Number.parseInt(key.slice(-16, -8), 16) >>> 0
    const b = Number.parseInt(key.slice(-8), 16) >>> 0
    data[i * 4] = i === 3 ? a >>> 16 : a
    data[i * 4 + 1] = i === 3 ? b >>> 16 : b
    data[i * 4 + 2] = a
    data[i * 4 + 3] = b
  }
  return data
}

export async function candidates(
  store: Store,
  parts: Part[],
  f: Features,
  signal?: AbortSignal,
  extra?: Uint32Array,
  removed?: Set<number>,
  take = 20,
) {
  const scores = new Float32Array(capacity)
  const probes = new Map<number, number[]>()
  for (let i = 0; i < f.count; i++)
    for (let t = 0; t < 2; t++)
      for (const mirror of [false, true]) {
        const k = keys(mirror ? f.flipped : f.bits, i * 4, t)
        const list = probes.get(k) ?? []
        if (list.length < 4) list.push(mirror ? ~i : i)
        probes.set(k, list)
      }
  const special = new Set<number>()
  if (extra)
    for (let i = 0; i < 16; i += 4) for (let t = 0; t < 2; t++) special.add(keys(extra, i, t))
  for (const k of special) if (!probes.has(k)) probes.set(k, [])
  const keysToRead = [...probes.keys()].sort((a, b) => a - b)
  const buffers = Array.from({ length: 32 }, () => new Uint8Array(maximum * stride))
  // A frequent corner must carry the same weight in a small new
  // part as in the rest of the index. Count its votes across all parts.
  const totals = new Float64Array(buckets)
  let bytes = 0
  for (const part of parts) {
    bytes += part.end - part.start
    if (parts.length === 1) break
    throwIfAborted(signal)
    const table = await directory(store, part)
    for (const k of keysToRead)
      totals[k] = Number(totals[k]) + Number(table[k + 1]) - Number(table[k])
  }
  const common = Math.max(12, bytes / 360000)
  for (const part of parts) {
    const table = await directory(store, part)
    async function vote(k: number, lane: number) {
      const start = Number(table[k])
      const count = Number(table[k + 1]) - start
      const frequency = parts.length === 1 ? count : Number(totals[k])
      if (!count || count > maximum || (!special.has(k) && frequency > common)) return
      const data = await store.read(part.start + start * stride, count * stride, buffers[lane])
      check(table, k, data)
      const records = words(data)
      if (extra && special.has(k)) {
        for (let j = 0; j < records.length; j += 3) {
          const id = Number(records[j]) - capacity
          if (id < 0 || id >= capacity) continue
          for (let i = 0; i <= 8; i += 4) {
            const a = Number(extra[i + 2]),
              b = Number(extra[i + 3])
            if (!(a || b)) continue
            const d = pop(a ^ Number(records[j + 1])) + pop(b ^ Number(records[j + 2]))
            if (d === 0 || (i === 8 && d <= 10))
              scores[id] = Math.max(Number(scores[id]), i < 8 ? 1e9 : 1e5 / (d + 1))
          }
        }
      }
      const weight = 1 / Math.sqrt(1 + frequency / 8)
      for (const q of probes.get(k) ?? []) {
        const i = (q < 0 ? ~q : q) * 4
        const src = q < 0 ? f.flipped : f.bits
        const a = Number(src[i + 2]),
          b = Number(src[i + 3])
        for (let j = 0; j < records.length; j += 3) {
          const distance = pop(a ^ Number(records[j + 1])) + pop(b ^ Number(records[j + 2]))
          if (distance > 12) continue
          const id = Number(records[j])
          if (id >= capacity) continue
          scores[id] = Number(scores[id]) + weight * (14 - distance) ** 2
        }
      }
    }
    for (let i = 0; i < keysToRead.length; i += 32) {
      throwIfAborted(signal)
      await Promise.all(keysToRead.slice(i, i + 32).map(vote))
    }
  }
  const ranked: { id: number; score: number }[] = []
  let threshold = 0,
    count = 0
  for (let id = 0; id < scores.length; id++) {
    const score = Number(scores[id])
    if (!score || removed?.has(id)) continue
    count++
    if (score <= threshold) continue
    ranked.push({ id, score })
    ranked.sort((a, b) => b.score - a.score)
    if (ranked.length >= take) {
      ranked.length = take
      threshold = ranked[take - 1]?.score ?? 0
    }
  }
  return { ranked, count, scores }
}
