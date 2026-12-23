export interface Gray {
  width: number
  height: number
  data: Uint8Array
}
export interface Features {
  count: number
  x: Float32Array
  y: Float32Array
  size: Float32Array
  angle: Float32Array
  bits: Uint32Array
  flipped: Uint32Array
}

export function reduce(g: Gray, side = 800): Gray {
  const scale = side / Math.max(g.width, g.height)
  if (scale >= 1) return g
  const width = Math.max(1, Math.round(g.width * scale)),
    height = Math.max(1, Math.round(g.height * scale))
  const data = new Uint8Array(width * height),
    sums = new Float64Array(width)
  const dx = g.width / width,
    dy = g.height / height
  if (Number.isInteger(dx) && Number.isInteger(dy)) {
    for (let y = 0; y < height; y++) {
      sums.fill(0)
      for (let j = 0; j < dy; j++) {
        let k = (y * dy + j) * g.width
        for (let x = 0; x < width; x++) {
          let sum = 0
          for (let i = 0; i < dx; i++) sum += Number(g.data[k++])
          sums[x] = Number(sums[x]) + sum
        }
      }
      for (let x = 0; x < width; x++) data[y * width + x] = Math.round(Number(sums[x]) / (dx * dy))
    }
    return { width, height, data }
  }
  // The part of each source column that belongs to a column of the result.
  const first = new Uint32Array(width),
    ends = new Uint32Array(width + 1),
    parts = new Float64Array(width * (Math.ceil(dx) + 2))
  for (let x = 0, k = 0; x < width; x++) {
    const right = Math.min(g.width, (x + 1) * dx)
    first[x] = Math.floor(x * dx)
    for (let i = Math.floor(x * dx); i < right; i++)
      parts[k++] = Math.min(i + 1, right) - Math.max(i, x * dx)
    ends[x + 1] = k
  }
  for (let y = 0; y < height; y++) {
    sums.fill(0)
    const end = Math.min(g.height, (y + 1) * dy)
    for (let j = Math.floor(y * dy); j < end; j++) {
      const weight = Math.min(j + 1, end) - Math.max(j, y * dy)
      const row = j * g.width
      for (let x = 0, k = 0; x < width; x++) {
        const stop = Number(ends[x + 1])
        let sum = 0
        for (let i = row + Number(first[x]); k < stop; k++, i++)
          sum += Number(g.data[i]) * Number(parts[k])
        sums[x] = Number(sums[x]) + weight * sum
      }
    }
    for (let x = 0; x < width; x++) data[y * width + x] = Math.round((sums[x] ?? 0) / (dx * dy))
  }
  return { width, height, data }
}

export function blur({ width: w, height: h, data }: Gray) {
  const mid = new Uint16Array(w * h),
    out = new Uint8Array(w * h)
  for (let i = 2; i < data.length - 2; i++)
    mid[i] =
      Number(data[i - 2]) +
      Number(data[i + 2]) +
      4 * (Number(data[i - 1]) + Number(data[i + 1])) +
      6 * Number(data[i])
  for (let i = 2 * w; i < data.length - 2 * w; i++)
    out[i] =
      (Number(mid[i - 2 * w]) +
        Number(mid[i + 2 * w]) +
        4 * (Number(mid[i - w]) + Number(mid[i + w])) +
        6 * Number(mid[i]) +
        128) >>
      8
  return out
}

// Keep the strongest corner in each cell. Accumulate the three gradient products
// over five rows, then slide a five-column window along the sums.
function corners(w: number, h: number, data: Uint8Array, want: number) {
  const cell = Math.max(6, Math.floor(Math.sqrt((w * h) / want) * 0.65)),
    cols = Math.ceil(w / cell)
  const score = new Float32Array(cols * Math.ceil(h / cell)),
    at = new Uint32Array(score.length)
  const row = new Int32Array(3 * w)
  for (let y = 11; y < h - 11; y++) {
    for (let x = 10; x < w - 10; x++) {
      const i = y * w + x,
        dx = Number(data[i + 1]) - Number(data[i - 1]),
        dy = Number(data[i + w]) - Number(data[i - w])
      const j = i - 5 * w,
        ux = y < 16 ? 0 : Number(data[j + 1]) - Number(data[j - 1]),
        uy = y < 16 ? 0 : Number(data[j + w]) - Number(data[j - w])
      row[x] = Number(row[x]) + dx * dx - ux * ux
      row[w + x] = Number(row[w + x]) + dy * dy - uy * uy
      row[2 * w + x] = Number(row[2 * w + x]) + dx * dy - ux * uy
    }
    if (y < 16) continue
    let a = 0,
      b = 0,
      c = 0
    const base = Math.floor((y - 2) / cell) * cols
    for (let x = 10; x < w - 12; x++) {
      a += Number(row[x]) - Number(row[x - 5])
      b += Number(row[w + x]) - Number(row[w + x - 5])
      c += Number(row[2 * w + x]) - Number(row[2 * w + x - 5])
      if (x < 16 || a + b < 900) continue
      const strength = a + b - Math.sqrt((a - b) ** 2 + 4 * c * c)
      const k = base + Math.floor((x - 2) / cell)
      if (strength > 800 && strength > Number(score[k])) {
        score[k] = strength
        at[k] = (y - 2) * w + x - 2
      }
    }
  }
  const order = Uint32Array.from(score, (_, i) => i).filter((i) => Number(score[i]) > 0)
  order.sort((i, j) => Number(score[j]) - Number(score[i]))
  return order.subarray(0, want).map((i) => Number(at[i]))
}

// Use the same 128 pairs in both pictures. Reflect each pair around the
// brightness gradient to describe a mirror image without a second pyramid.
function pattern() {
  let state = 0x2f6e2b1
  const next = () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 4294967296
  }
  const offsets = new Float32Array(512)
  for (let i = 0; i < 512; i += 2) {
    const r = 11 * Math.sqrt(next()) * Math.sqrt(next()),
      a = next() * 2 * Math.PI
    offsets[i] = r * Math.cos(a)
    offsets[i + 1] = r * Math.sin(a)
  }
  return offsets
}
const offsets = pattern()

export function features(g: Gray, limit = 1000): Features {
  const make = () => new Float32Array(limit)
  const x = make(),
    y = make(),
    size = make(),
    angle = make(),
    bits = new Uint32Array(limit * 4),
    flipped = new Uint32Array(limit * 4)
  let count = 0,
    level = g
  for (let l = 0; l < 9 && count < limit; l++) {
    const { width: w, height: h } = level
    if (Math.min(w, h) < 36) break
    const data = blur(level)
    const want = Math.min(limit - count, Math.ceil(limit * 0.235 * 0.79 ** l))
    for (const i of corners(w, h, data, want)) {
      let mx = 0,
        my = 0
      for (let v = -10; v <= 10; v++) {
        const end = Math.floor(Math.sqrt(100 - v * v))
        for (let u = -end; u <= end; u++) {
          const p = Number(data[i + v * w + u])
          mx += p * u
          my += p * v
        }
      }
      const a = Math.atan2(my, mx),
        c = Math.cos(a),
        s = Math.sin(a)
      x[count] = (((i % w) + 0.5) * g.width) / w
      y[count] = ((Math.floor(i / w) + 0.5) * g.height) / h
      size[count] = g.width / w
      angle[count] = a
      for (let k = 0; k < 4; k++) {
        let normal = 0,
          mirror = 0
        for (let j = 0; j < 32; j++) {
          const p = (32 * k + j) * 4
          const u = Number(offsets[p]),
            v = Number(offsets[p + 1]),
            r = Number(offsets[p + 2]),
            t = Number(offsets[p + 3])
          if (
            Number(data[i + Math.round(c * u - s * v) + w * Math.round(s * u + c * v)]) <
            Number(data[i + Math.round(c * r - s * t) + w * Math.round(s * r + c * t)])
          )
            normal |= 1 << j
          if (
            Number(data[i + Math.round(c * u + s * v) + w * Math.round(s * u - c * v)]) <
            Number(data[i + Math.round(c * r + s * t) + w * Math.round(s * r - c * t)])
          )
            mirror |= 1 << j
        }
        bits[4 * count + k] = normal
        flipped[4 * count + k] = mirror
      }
      count++
    }
    level = reduce(level, Math.round(Math.max(w, h) / 1.25))
  }
  return { x, y, size, angle, bits, flipped, count }
}

// One picture is often compared with many others. What was found belongs to its samples, so it goes
// away with them.
const found = new WeakMap<Uint8Array, Map<string, Features>>()
/** `features` of a picture that does not change. */
export function featuresOf(g: Gray, limit: number): Features {
  const known = found.get(g.data) ?? new Map<string, Features>()
  const key = `${g.width}/${limit}`
  const made = known.get(key) ?? features(g, limit)
  found.set(g.data, known.set(key, made))
  return made
}
const negatives = new WeakMap<Uint8Array, Uint8Array>()
export function negativeOf(g: Gray): Gray {
  let data = negatives.get(g.data)
  if (!data) {
    data = g.data.map((value) => 255 - value)
    negatives.set(g.data, data)
  }
  return { ...g, data }
}

export function pop(v: number) {
  v -= (v >>> 1) & 0x55555555
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333)
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24
}

export function normalize(samples: Float32Array | Float64Array | Uint16Array) {
  let low = Infinity,
    high = -Infinity
  for (let i = 0; i < samples.length; i++) {
    const v = Number(samples[i])
    if (Number.isFinite(v)) {
      low = Math.min(low, v)
      high = Math.max(high, v)
    }
  }
  const data = new Uint8Array(samples.length)
  if (high > low)
    for (let i = 0; i < data.length; i++)
      data[i] = Math.round(((Number(samples[i]) - low) * 255) / (high - low))
  return data
}
