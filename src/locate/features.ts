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

// Loops over samples here and in the related files read with `?? 0`. Safari and Firefox run
// `Number()` around an array element much slower, above all when the element is not an integer.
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
          for (let i = 0; i < dx; i++) sum += g.data[k++] ?? 0
          sums[x] = (sums[x] ?? 0) + sum
        }
      }
      for (let x = 0; x < width; x++) data[y * width + x] = Math.round((sums[x] ?? 0) / (dx * dy))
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
  if (dx <= 2 && dy <= 2 && g.width > 2) {
    // At most three columns and three rows meet in a sample. The unused ones weigh nothing.
    const taps = new Float64Array(3 * width)
    for (let x = 0; x < width; x++) {
      const from = first[x] ?? 0,
        at = Math.min(from, g.width - 3),
        k = ends[x] ?? 0
      for (let i = k; i < (ends[x + 1] ?? 0); i++) taps[3 * x + from - at + i - k] = parts[i] ?? 0
      first[x] = at
    }
    const area = dx * dy
    const ring = new Float64Array(3 * width)
    let ready = 0
    for (let y = 0; y < height; y++) {
      const top = Math.floor(y * dy),
        end = Math.min(g.height, (y + 1) * dy)
      for (; ready < end; ready++) {
        const row = ready * g.width,
          to = (ready % 3) * width
        for (let x = 0, k = 0; x < width; x++, k += 3) {
          const i = row + (first[x] ?? 0)
          ring[to + x] =
            (g.data[i] ?? 0) * (taps[k] ?? 0) +
            (g.data[i + 1] ?? 0) * (taps[k + 1] ?? 0) +
            (g.data[i + 2] ?? 0) * (taps[k + 2] ?? 0)
        }
      }
      const weight = (j: number) => (j < end ? Math.min(j + 1, end) - Math.max(j, y * dy) : 0)
      const a = weight(top),
        b = weight(top + 1),
        c = weight(top + 2)
      const p = (top % 3) * width,
        q = ((top + 1) % 3) * width,
        r = ((top + 2) % 3) * width,
        to = y * width
      for (let x = 0; x < width; x++)
        data[to + x] =
          (a * (ring[p + x] ?? 0) + b * (ring[q + x] ?? 0) + c * (ring[r + x] ?? 0)) / area + 0.5
    }
    return { width, height, data }
  }
  // Two rows of the result can share a source row, so its sums stay for the next one.
  const across = new Float64Array(width)
  let known = -1
  for (let y = 0; y < height; y++) {
    sums.fill(0)
    const end = Math.min(g.height, (y + 1) * dy)
    for (let j = Math.floor(y * dy); j < end; j++) {
      if (j !== known) {
        known = j
        const row = j * g.width
        for (let x = 0, k = 0; x < width; x++) {
          const stop = ends[x + 1] ?? 0
          let sum = 0
          for (let i = row + (first[x] ?? 0); k < stop; k++, i++)
            sum += (g.data[i] ?? 0) * (parts[k] ?? 0)
          across[x] = sum
        }
      }
      const weight = Math.min(j + 1, end) - Math.max(j, y * dy)
      for (let x = 0; x < width; x++) sums[x] = (sums[x] ?? 0) + weight * (across[x] ?? 0)
    }
    for (let x = 0; x < width; x++) data[y * width + x] = Math.round((sums[x] ?? 0) / (dx * dy))
  }
  return { width, height, data }
}

// Weights 1, 4, 6, 4 and 1 in both directions. Two sums of 16 bits share a number, and the sums of
// the last five rows wait in a ring. A row goes on into the next one at its ends.
export function blur({ width: w, height: h, data }: Gray) {
  const half = w >> 1,
    stride = half + 1
  const ring = new Int32Array(5 * stride),
    out = new Uint8Array(w * h)
  let a = 0,
    b = 0,
    c = data[0] ?? 0,
    d = data[1] ?? 0
  for (let y = 0, i = 2; y < h; y++) {
    const last = y * w + w + 2 > data.length ? data.length : Infinity
    const row = (y % 5) * stride
    for (let k = 0; k < half; k++, i += 2) {
      const e = i < last ? (data[i] ?? 0) : 0,
        f = i + 1 < last ? (data[i + 1] ?? 0) : 0
      ring[row + k] = (a + e + 4 * (b + d) + 6 * c) | ((b + f + 4 * (c + e) + 6 * d) << 16)
      a = c
      b = d
      c = e
      d = f
    }
    if (w & 1) {
      const e = i < last ? (data[i] ?? 0) : 0
      ring[row + half] = a + e + 4 * (b + d) + 6 * c
      a = b
      b = c
      c = d
      d = e
      i++
    }
    // The first two and the last two samples have no complete window.
    if (y === 0) ring[row] = 0
    if (y === h - 1) {
      ring[row + half] = 0
      ring[row + half - 1] = w & 1 ? (ring[row + half - 1] ?? 0) & 0xffff : 0
    }
    if (y < 4) continue
    const top = ((y + 1) % 5) * stride,
      above = ((y + 2) % 5) * stride,
      center = ((y + 3) % 5) * stride,
      below = ((y + 4) % 5) * stride
    let at = (y - 2) * w
    for (let k = 0; k < half; k++, at += 2) {
      const sum =
        (ring[top + k] ?? 0) +
        (ring[row + k] ?? 0) +
        4 * ((ring[above + k] ?? 0) + (ring[below + k] ?? 0)) +
        6 * (ring[center + k] ?? 0) +
        0x800080
      out[at] = sum >> 8
      out[at + 1] = sum >> 24
    }
    if (w & 1)
      out[at] =
        ((ring[top + half] ?? 0) +
          (ring[row + half] ?? 0) +
          4 * ((ring[above + half] ?? 0) + (ring[below + half] ?? 0)) +
          6 * (ring[center + half] ?? 0) +
          128) >>
        8
  }
  return out
}

// Keep the strongest corner in each cell. Accumulate the three gradient products
// over five rows, then slide a five-column window along the sums.
function corners(w: number, h: number, data: Uint8Array, want: number) {
  const cell = Math.max(6, Math.floor(Math.sqrt((w * h) / want) * 0.65)),
    cols = Math.ceil(w / cell)
  const score = new Float32Array(cols * Math.ceil(h / cell)),
    at = new Uint32Array(score.length)
  const xx = new Int32Array(w),
    yy = new Int32Array(w),
    xy = new Int32Array(w)
  for (let y = 11; y < h - 11; y++) {
    const i = y * w,
      j = i - 5 * w
    const full = y >= 16
    const base = Math.floor((y - 2) / cell) * cols
    let left = data[i + 9] ?? 0,
      middle = data[i + 10] ?? 0
    let left5 = data[j + 9] ?? 0,
      middle5 = data[j + 10] ?? 0
    let a = 0,
      b = 0,
      c = 0
    // The window ends at column x, so its center is two columns to the left.
    let k = base + Math.floor(14 / cell),
      next = (Math.floor(14 / cell) + 1) * cell + 2
    let best = Math.max(800, score[k] ?? 0)
    for (let x = 10; x < w - 10; x++) {
      const right = data[i + x + 1] ?? 0
      const dx = right - left,
        dy = (data[i + w + x] ?? 0) - (data[i - w + x] ?? 0)
      left = middle
      middle = right
      let sx = (xx[x] ?? 0) + dx * dx,
        sy = (yy[x] ?? 0) + dy * dy,
        sxy = (xy[x] ?? 0) + dx * dy
      if (full) {
        const right5 = data[j + x + 1] ?? 0
        const ux = right5 - left5,
          uy = (data[j + w + x] ?? 0) - (data[j - w + x] ?? 0)
        left5 = middle5
        middle5 = right5
        sx -= ux * ux
        sy -= uy * uy
        sxy -= ux * uy
      }
      xx[x] = sx
      yy[x] = sy
      xy[x] = sxy
      if (!full) continue
      a += sx - (xx[x - 5] ?? 0)
      b += sy - (yy[x - 5] ?? 0)
      c += sxy - (xy[x - 5] ?? 0)
      if (x === next) {
        next += cell
        best = Math.max(800, score[++k] ?? 0)
      }
      // The strength is at most twice the smaller sum. Only a few places need the root.
      if (x < 16 || x >= w - 12 || 2 * a <= best || 2 * b <= best || a + b < 900) continue
      const strength = a + b - Math.sqrt((a - b) ** 2 + 4 * c * c)
      if (strength > best) {
        score[k] = strength
        best = score[k] ?? 0
        at[k] = i - 2 * w + x - 2
      }
    }
  }
  const order = Uint32Array.from(score, (_, i) => i).filter((i) => (score[i] ?? 0) > 0)
  order.sort((i, j) => (score[j] ?? 0) - (score[i] ?? 0))
  return order.subarray(0, want).map((i) => at[i] ?? 0)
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
// Half the width of each row in a circle with a radius of 10 pixels.
const disk = Uint8Array.from({ length: 21 }, (_, i) => Math.sqrt(100 - (i - 10) ** 2))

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
        const end = disk[v + 10] ?? 0,
          row = i + v * w
        let sum = 0
        for (let u = -end; u <= end; u++) {
          const p = data[row + u] ?? 0
          mx += p * u
          sum += p
        }
        my += sum * v
      }
      const a = Math.atan2(my, mx),
        c = Math.cos(a),
        s = Math.sin(a)
      x[count] = (((i % w) + 0.5) * g.width) / w
      y[count] = ((Math.floor(i / w) + 0.5) * g.height) / h
      size[count] = g.width / w
      angle[count] = a
      // Adding 32.5 rounds the offsets, which are at most 11, after the fraction is cut off.
      const from = i - 32 * w - 32
      for (let k = 0; k < 4; k++) {
        let normal = 0,
          mirror = 0
        for (let j = 0; j < 32; j++) {
          const p = (32 * k + j) * 4
          const u = offsets[p] ?? 0,
            v = offsets[p + 1] ?? 0,
            r = offsets[p + 2] ?? 0,
            t = offsets[p + 3] ?? 0
          const cu = c * u + 32.5,
            sv = s * v,
            su = s * u + 32.5,
            cv = c * v,
            cr = c * r + 32.5,
            st = s * t,
            sr = s * r + 32.5,
            ct = c * t
          // The sign of the difference is the bit, so no branch has to guess it.
          normal |=
            (((data[from + ((cu - sv) | 0) + w * ((su + cv) | 0)] ?? 0) -
              (data[from + ((cr - st) | 0) + w * ((sr + ct) | 0)] ?? 0)) >>>
              31) <<
            j
          mirror |=
            (((data[from + ((cu + sv) | 0) + w * ((su - cv) | 0)] ?? 0) -
              (data[from + ((cr + st) | 0) + w * ((sr - ct) | 0)] ?? 0)) >>>
              31) <<
            j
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

/** Counts the bits of three words together. */
export function pop3(u: number, v: number, w: number) {
  u -= (u >>> 1) & 0x55555555
  v -= (v >>> 1) & 0x55555555
  w -= (w >>> 1) & 0x55555555
  u =
    (u & 0x33333333) +
    ((u >>> 2) & 0x33333333) +
    (v & 0x33333333) +
    ((v >>> 2) & 0x33333333) +
    (w & 0x33333333) +
    ((w >>> 2) & 0x33333333)
  return Math.imul((u & 0x0f0f0f0f) + ((u >>> 4) & 0x0f0f0f0f), 0x01010101) >>> 24
}

export function normalize(samples: Float32Array | Float64Array | Uint16Array) {
  let low = Infinity,
    high = -Infinity
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] ?? 0
    if (v < low && v !== -Infinity) low = v
    if (v > high && v !== Infinity) high = v
  }
  const data = new Uint8Array(samples.length)
  if (high > low)
    for (let i = 0; i < data.length; i++)
      data[i] = Math.round((((samples[i] ?? 0) - low) * 255) / (high - low))
  return data
}
