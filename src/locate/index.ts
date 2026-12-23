import { invalidInput, limitExceeded } from '../errors.ts'
import { type Features, features, type Gray, pop, pop3, reduce } from './features.ts'

// Four words of comparisons and one word for position, size and direction.
const words = 5,
  limit = 1000,
  tables = 12
const magic = 0x31494a50
function describe(f: Features) {
  const record = new Uint32Array(f.count * words)
  for (let i = 0; i < f.count; i++) {
    for (let j = 0; j < 4; j++) record[i * words + j] = Number(f.bits[i * 4 + j])
    const x = Math.round(Number(f.x[i])),
      y = Math.round(Number(f.y[i]))
    const level = Math.round(Math.log(Number(f.size[i])) / Math.log(1.25))
    const angle = Math.round((Number(f.angle[i]) * 128) / Math.PI) & 255
    record[i * words + 4] = x | (y << 10) | (level << 20) | (angle << 24)
  }
  return record
}

function key(data: Uint32Array, i: number, t: number, buckets: number) {
  const a = Number(data[i + (t & 3)]),
    b = Number(data[i + ((t + 1) & 3)])
  const shift = (t >> 2) * 10
  return ((a >>> shift) ^ (b << (32 - shift))) & (buckets - 1)
}

interface Entry {
  id: number
  data: Uint32Array
}
function build(entries: Entry[]) {
  const buckets = 1 << Math.min(17, 9 + Math.floor(Math.log2(Math.max(1, entries.length))))
  const count = entries.reduce((n, e) => n + e.data.length / words, 0)
  const start = new Uint32Array(tables * buckets + 1),
    ids = new Uint32Array(count * tables)
  for (const { data } of entries)
    for (let i = 0; i < data.length; i += words)
      for (let t = 0; t < tables; t++) {
        const k = t * buckets + key(data, i, t, buckets)
        start[k] = Number(start[k]) + 1
      }
  let end = 0
  for (let k = 0; k < start.length; k++) {
    end += Number(start[k])
    start[k] = end
  }
  for (let j = 0; j < entries.length; j++) {
    const data = entries[j]?.data
    if (!data) continue
    for (let i = 0; i < data.length; i += words)
      for (let t = 0; t < tables; t++) {
        const k = t * buckets + key(data, i, t, buckets)
        const at = Number(start[k]) - 1
        start[k] = at
        ids[at] = j * limit + i / words
      }
  }
  // A folder asks one question per entry. Reuse the vote tables for the whole run.
  const bins = new Float32Array(entries.length * 17 * 16)
  const last = new Uint32Array(bins.length),
    previous = new Uint16Array(bins.length)
  return { entries, start, ids, buckets, bins, last, previous }
}

/** Candidate ids only. Verify each candidate with locate before reporting a copy. */
export class PictureIndex {
  readonly #records = new Map<number, Uint32Array>()
  #lookup: ReturnType<typeof build> | undefined
  add(id: number, picture: Gray) {
    this.addFeatures(id, features(reduce(picture), limit))
  }
  addFeatures(id: number, f: Features) {
    if (f.count > limit) throw invalidInput('Use at most 1000 corners.')
    if (!Number.isInteger(id) || id < 0 || id > 0xffffffff)
      throw invalidInput('Use an unsigned 32-bit picture id.')
    if (this.#records.size >= 20000 && !this.#records.has(id))
      throw limitExceeded('Split the index at 20000 pictures.')
    this.#records.set(id, describe(f))
    this.#lookup = undefined
  }
  remove(id: number) {
    this.#lookup = undefined
    return this.#records.delete(id)
  }
  get bytes() {
    let size = 0
    for (const data of this.#records.values()) size += data.byteLength
    if (this.#lookup) {
      const { ids, start, bins, last, previous } = this.#lookup
      size +=
        ids.byteLength + start.byteLength + bins.byteLength + last.byteLength + previous.byteLength
    }
    return size
  }
  candidates(picture: Gray, take = 20) {
    return this.ranked(features(reduce(picture)), take).map((v) => v.id)
  }
  ranked(f: Features, take: number, maxBucket = 512) {
    this.#lookup ??= build(Array.from(this.#records, ([id, data]) => ({ id, data })))
    const { entries, start, ids, buckets, bins, last, previous } = this.#lookup
    const scores = new Float64Array(entries.length)
    // Vote in bins of scale and angle. Downweight corners that occur in many files.
    // A zero bin makes its previous position and corner irrelevant.
    const zoom = Float32Array.from({ length: 17 }, (_, i) => 1.25 ** (i - 8))
    const sine = Float32Array.from({ length: 16 }, (_, i) => Math.sin((i * Math.PI) / 8))
    const best = new Uint8Array(entries.length).fill(255),
      where = new Uint32Array(entries.length)
    const touched = new Uint32Array(entries.length)
    for (const mirror of [false, true]) {
      bins.fill(0)
      const bits = mirror ? f.flipped : f.bits
      for (let i = 0; i < f.count; i++) {
        let n = 0
        const offset = i * 4
        const a = Number(bits[offset]),
          b = Number(bits[offset + 1]),
          c = Number(bits[offset + 2]),
          d = Number(bits[offset + 3])
        for (let t = 0; t < tables; t++) {
          const k = t * buckets + key(bits, offset, t, buckets),
            from = Number(start[k]),
            to = Number(start[k + 1])
          if (to - from > maxBucket) continue
          for (let at = from; at < to; at++) {
            const id = Number(ids[at]),
              owner = (id / limit) | 0,
              j = (id - owner * limit) * words
            const data = entries[owner]?.data
            if (!data) continue
            // Three words tell most corners apart.
            let distance = pop3(
              a ^ Number(data[j]),
              b ^ Number(data[j + 1]),
              c ^ Number(data[j + 2]),
            )
            if (distance > 31) continue
            distance += pop(d ^ Number(data[j + 3]))
            if (distance > 31 || distance >= Number(best[owner])) continue
            if (best[owner] === 255) touched[n++] = owner
            best[owner] = distance
            where[owner] = Number(data[j + 4])
          }
        }
        const level = Math.round(Math.log(Number(f.size[i])) / Math.log(1.25))
        const direction = (Number(f.angle[i]) * 128) / Math.PI
        for (let j = 0; j < n; j++) {
          const owner = Number(touched[j]),
            r = Number(where[owner])
          const u = ((r >>> 20) & 15) - level + 8
          const angle = Math.round(((r >>> 24) + (mirror ? direction - 128 : -direction)) / 16) & 15
          const at = (owner * 17 + u) * 16 + angle
          const weight = ((36 - Number(best[owner])) / 30) ** 2 / Math.sqrt(n)
          best[owner] = 255
          // Two corners at the same scale and angle should also predict
          // the same shift. Reward agreement across distinct locations.
          let bonus = 1
          if (bins[at]) {
            const q = Number(last[at]),
              k = Number(previous[at])
            const x = (Number(f.x[i]) - Number(f.x[k])) * (mirror ? -1 : 1),
              y = Number(f.y[i]) - Number(f.y[k])
            const c = Number(sine[(angle + 4) & 15]),
              s = Number(sine[angle]),
              scale = Number(zoom[u])
            const dx = (r & 1023) - (q & 1023) - scale * (c * x - s * y)
            const dy = ((r >>> 10) & 1023) - ((q >>> 10) & 1023) - scale * (s * x + c * y)
            if (
              x * x + y * y > 256 &&
              dx * dx + dy * dy < 64 + 0.06 * scale * scale * (x * x + y * y)
            )
              bonus = 6
          }
          last[at] = r
          previous[at] = i
          bins[at] = Number(bins[at]) + weight * bonus
        }
      }
      for (let i = 0; i < bins.length; i++) {
        const owner = Math.floor(i / 272)
        if (Number(bins[i]) > Number(scores[owner])) scores[owner] = Number(bins[i])
      }
    }
    return entries
      .map(({ id }, i) => ({ id, score: Number(scores[i]) }))
      .filter((v) => v.score > 0)
      .sort((a, b) => b.score - a.score || a.id - b.id)
      .slice(0, take)
  }

  save() {
    let size = 8
    for (const data of this.#records.values()) size += 8 + data.byteLength
    const bytes = new Uint8Array(size),
      view = new DataView(bytes.buffer)
    let offset = 0
    const put = (word: number) => {
      view.setUint32(offset, word, true)
      offset += 4
    }
    put(magic)
    put(this.#records.size)
    for (const [id, data] of this.#records) {
      put(id)
      put(data.length / words)
      for (const word of data) put(word)
    }
    return bytes
  }

  static load(bytes: Uint8Array) {
    const index = new PictureIndex()
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let offset = 0
    const fail = () => invalidInput('Invalid picture index. Build it again from the pictures.')
    function get() {
      if (offset + 4 > bytes.length) throw fail()
      const v = view.getUint32(offset, true)
      offset += 4
      return v
    }
    if (get() !== magic) throw fail()
    const count = get()
    if (count > 20000) throw fail()
    for (let i = 0; i < count; i++) {
      const id = get(),
        length = get()
      if (length > limit || offset + length * words * 4 > bytes.length || index.#records.has(id))
        throw fail()
      const data = new Uint32Array(length * words)
      for (let j = 0; j < data.length; j++) {
        const value = get()
        if (j % words === 4 && ((value >>> 20) & 15) > 8) throw fail()
        data[j] = value
      }
      index.#records.set(id, data)
    }
    if (offset !== bytes.length) throw fail()
    return index
  }
}
