import { blur, type Gray, reduce } from './features.ts'
import { around, inverse, type Matrix, moved, point } from './fit.ts'
import { type Region, rescale, sample, verify } from './verify.ts'

type Fit = Omit<ReturnType<typeof verify>, 'm'> & { m: Matrix }

const cornersOf = (m: Matrix, { width, height }: Gray) => [
  point(m, 0, 0),
  point(m, width, 0),
  point(m, width, height),
  point(m, 0, height),
]

const within = (regions: readonly Region[], x: number, y: number) =>
  regions.some((r) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height)

/** Correlates the samples of the part with the view at every offset from `start`. */
function slide(
  values: number[],
  places: number[],
  { data, width }: Gray,
  start: number,
  columns: number,
  rows: number,
) {
  // The first samples come from everywhere in the part, so that they can rule out most offsets.
  const mixed = (i: number) => Math.imul(i + 1, 2654435761) >>> 0
  const order = Uint32Array.from(values.keys()).sort((a, b) => mixed(a) - mixed(b))
  const n = order.length,
    few = 32
  const own = Float64Array.from(order, (i) => values[i] ?? 0),
    at = Int32Array.from(order, (i) => (places[i] ?? 0) - start)
  const scores = new Float32Array(columns * rows)
  for (let row = 0, k = 0; row < rows; row++)
    for (let offset = row * width, end = offset + columns; offset < end; offset++, k++) {
      let a = 0,
        b = 0,
        aa = 0,
        bb = 0,
        ab = 0
      for (let i = 0; i < n; i++) {
        const q = own[i] ?? 0,
          r = data[(at[i] ?? 0) + offset] ?? 0
        a += q
        b += r
        aa += q * q
        bb += r * r
        ab += q * r
        if (i !== few && i !== n - 1) continue
        const m = i + 1
        const likeness = (ab * m - a * b) / Math.sqrt((aa * m - a * a) * (bb * m - b * b) + 1)
        if (likeness < 0.5) break
        if (m === n) scores[k] = likeness
      }
    }
  return scores
}

/**
 * Slides the part over a small view of the whole, with the size and turn that it has at `m`, and
 * lists where it looks most alike. Corners cannot tell: in a pattern each of them has many equal
 * partners, so every place gets only a few of the votes.
 */
function alike(p: Gray, w: Gray, m: Matrix, regions: readonly Region[] | undefined) {
  const corners = cornersOf(m, p)
  const area = around(corners, 0, w)
  // The part gets at least 20 pixels, and the whole at least 200.
  const long = Math.max(w.width, w.height)
  const view = reduce(w, Math.max(200, (20 * long) / Math.max(area.width, area.height)))
  const sx = view.width / w.width,
    sy = view.height / w.height
  const zoom = Math.hypot(m.a, m.c) * sx
  const small = reduce(p, zoom * Math.max(p.width, p.height))
  const px = small.width / p.width,
    py = small.height / p.height
  const back = inverse(rescale(m, px, py, sx, sy))
  const step = Math.ceil((Math.max(area.width, area.height) * sx) / 20)
  const values = [],
    places = []
  let left = view.width,
    right = 0,
    top = view.height,
    bottom = 0
  for (
    let y = Math.floor(area.y * sy);
    y < Math.min(view.height, (area.y + area.height) * sy);
    y += step
  )
    for (
      let x = Math.floor(area.x * sx);
      x < Math.min(view.width, (area.x + area.width) * sx);
      x += step
    ) {
      const { x: u, y: v } = point(back, x + 0.5, y + 0.5)
      if (!(u >= 0.5 && v >= 0.5 && u < small.width - 0.5 && v < small.height - 0.5)) continue
      if (regions && !within(regions, u / px, v / py)) continue
      values.push(sample(small, u - 0.5, v - 0.5))
      places.push(y * view.width + x)
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  const n = values.length
  if (n < 24) return { own: 0, peaks: [] }
  const columns = view.width - right + left,
    rows = view.height - bottom + top
  const scores = slide(values, places, view, top * view.width + left, columns, rows)
  const score = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < columns && y < rows ? (scores[y * columns + x] ?? 0) : 0
  const peaks = []
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < columns; x++) {
      const v = score(x, y)
      if (v < 0.7) continue
      let highest = true
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++) {
          const other = score(x + i, y + j)
          if (other > v || (other === v && (j < 0 || (j === 0 && i < 0)))) highest = false
        }
      if (!highest) continue
      // The top of a parabola through the neighbors is the place between two pixels.
      const between = (a: number, b: number) => (a && b ? (a - b) / (2 * (a - 2 * v + b)) : 0)
      const dx = x - left + between(score(x - 1, y), score(x + 1, y)),
        dy = y - top + between(score(x, y - 1), score(x, y + 1))
      peaks.push({ v, near: Math.hypot(dx, dy) < 1.5, m: moved(m, dx / sx, dy / sy) })
    }
  return { own: score(left, top), peaks }
}

const edge = 2
/** Samples with the least and the greatest value around each. A missing sample is below 0. */
function surface(data: Float32Array, width: number) {
  const low = new Float32Array(data.length).fill(-1),
    high = new Float32Array(data.length).fill(-1)
  for (let i = width + 1; i < data.length - width - 1; i++) {
    let least = Infinity,
      greatest = -Infinity
    for (let row = i - width; row <= i + width; row += width)
      for (let k = row - 1; k <= row + 1; k++) {
        const v = data[k] ?? 0
        if (v < least) least = v
        if (v > greatest) greatest = v
      }
    low[i] = least
    high[i] = greatest
  }
  return { data, low, high }
}
type Surface = ReturnType<typeof surface>

/** How far two samples are apart. An edge that lies up to a pixel off is no difference. */
function apart(a: Surface, b: Surface, i: number) {
  const u = a.data[i] ?? 0,
    v = b.data[i] ?? 0
  // A thin line shows only from its own side.
  return Math.max(
    0,
    (b.low[i] ?? 0) - u,
    u - (b.high[i] ?? 0),
    (a.low[i] ?? 0) - v,
    v - (a.high[i] ?? 0),
  )
}

/** The whole under the pixels of the part, and the part in the same brightness. */
function under({ width, height, data }: Gray, w: Gray, m: Matrix) {
  const place = new Float32Array(data.length).fill(-1)
  const back = { width: w.width - 1 - edge, height: w.height - 1 - edge }
  let n = 0,
    x = 0,
    y = 0,
    xx = 0,
    xy = 0
  const { a, b, c, d, tx, ty, g = 0, h = 0 } = m
  // The blur has no samples in the outer rows and columns.
  for (let j = edge; j < height - edge; j++)
    for (let i = edge; i < width - edge; i++) {
      const z = 1 + g * (i + 0.5) + h * (j + 0.5)
      const u = (a * (i + 0.5) + b * (j + 0.5) + tx) / z - 0.5,
        v = (c * (i + 0.5) + d * (j + 0.5) + ty) / z - 0.5
      if (!(u >= edge && v >= edge && u < back.width && v < back.height)) continue
      const q = data[j * width + i] ?? 0,
        r = sample(w, u, v)
      place[j * width + i] = r
      n++
      x += q
      y += r
      xx += q * q
      xy += q * r
    }
  const gain = (xy * n - x * y) / Math.max(1, xx * n - x * x),
    offset = (y - gain * x) / Math.max(1, n)
  return {
    place: surface(place, width),
    part: surface(
      Float32Array.from(data, (v) => v * gain + offset),
      width,
    ),
  }
}
type Under = ReturnType<typeof under>

// Below this many gray levels, a difference can come from compression. Fewer pixels are a speck.
const visible = 12,
  speck = 8
/**
 * Says at which of two places the part belongs, from the pixels where the places differ visibly.
 * 1 is for the first place, -1 for the second one, and 0 for both. `counts` leaves out the pixels
 * around a shared region, which belong to other pictures.
 */
function choose(a: Under, b: Under, counts?: (i: number) => boolean) {
  let count = 0,
    all = 0,
    votes = 0
  for (let i = 0; i < a.place.low.length; i++) {
    if ((a.place.low[i] ?? 0) < 0 || (b.place.low[i] ?? 0) < 0) continue
    const difference = apart(a.place, b.place, i)
    if (difference < visible || counts?.(i) === false) continue
    count++
    all += difference
    votes += apart(b.part, b.place, i) - apart(a.part, a.place, i)
  }
  return count < speck || Math.abs(votes) < 0.3 * all ? 0 : Math.sign(votes)
}

/** Reflects the part left to right, top to bottom, or both, before the map. */
function flipped(m: Matrix, { width, height }: Gray, across: boolean, down: boolean): Matrix {
  const { a, b, c, d, tx, ty, g = 0, h = 0 } = m
  const u = across ? width : 0,
    v = down ? height : 0,
    x = across ? -1 : 1,
    y = down ? -1 : 1,
    z = 1 + g * u + h * v
  return {
    a: (x * a) / z,
    b: (y * b) / z,
    c: (x * c) / z,
    d: (y * d) / z,
    g: (x * g) / z,
    h: (y * h) / z,
    tx: (tx + a * u + b * v) / z,
    ty: (ty + c * u + d * v) / z,
  }
}
const flips = [
  [true, false],
  [false, true],
  [true, true],
] as const

/** Whether a small view of the part looks like its own reflection. */
function symmetric({ width, height, data }: Gray, across: boolean, down: boolean) {
  let a = 0,
    aa = 0,
    ab = 0
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const other = (down ? height - 1 - y : y) * width + (across ? width - 1 - x : x)
      const q = data[i] ?? 0
      a += q
      aa += q * q
      ab += q * (data[other] ?? 0)
    }
  // The reflection has the same samples, so its mean and spread are the same.
  const n = data.length
  return ab * n - a * a > 0.6 * (aa * n - a * a)
}

/** Mirrored maps come after all others, and then a larger turn after a smaller one. */
function oddness({ a, b, c, d }: Matrix) {
  const mirrored = a * d - b * c < 0
  return (mirrored ? 4 : 0) + Math.abs(Math.atan2(mirrored ? -c : c, mirrored ? -a : a))
}

// Measuring a place takes some milliseconds. The part looks most alike at the places that count.
const most = 6

type Area = ReturnType<typeof around>

function plain({ data, width }: Gray, area: Area): Gray {
  const cut = { ...area, data: new Uint8Array(area.width * area.height) }
  for (let row = 0; row < area.height; row++) {
    const from = (area.y + row) * width + area.x
    cut.data.set(data.subarray(from, from + area.width), row * area.width)
  }
  return cut
}

/**
 * Looks for other places with the pixels, also for reflections of the part. Returns the place that
 * fits best, and another one if no visible difference between the two speaks for either. `crop` cuts
 * a place out of the whole, in the brightness of the part.
 */
export function decide(
  p: Gray,
  w: Gray,
  found: Fit,
  also: readonly Matrix[] = [],
  crop: (w: Gray, area: Area) => Gray = plain,
) {
  const zoom = Math.hypot(found.m.a, found.m.c)
  /** How far the middle of the part is moved, in parts, and whether it is also turned or mirrored. */
  function between(m: Matrix, n: Matrix) {
    const from = point(m, p.width / 2, p.height / 2),
      to = point(n, p.width / 2, p.height / 2)
    return {
      distance: Math.hypot(to.x - from.x, to.y - from.y) / (zoom * Math.min(p.width, p.height)),
      turned: m.a * n.a + m.c * n.c < 0 || oddness(m) >= 4 !== oddness(n) >= 4,
    }
  }
  let own: Gray | undefined
  /** One place, cut out of the whole. */
  function look(m: Matrix, adjust: boolean | 'doubtful') {
    const area = around(cornersOf(m, p), 4 + Math.ceil(4 * zoom), w)
    if (Math.min(area.width, area.height) < 24) return
    const { x, y } = area
    const cut = crop(w, area)
    const fit = verify(p, cut, moved(m, -x, -y), adjust)
    return { fit: { ...fit, m: moved(fit.m, x, y) }, at: fit.m, cut }
  }
  type Look = NonNullable<ReturnType<typeof look>>
  function seen({ at, cut }: Look) {
    if (!own) {
      const small = reduce(p, zoom * Math.max(p.width, p.height))
      own = { ...small, data: blur(small) }
    }
    const view = reduce(cut, Math.max(cut.width, cut.height) / zoom)
    return under(
      own,
      { ...view, data: blur(view) },
      rescale(
        at,
        own.width / p.width,
        own.height / p.height,
        view.width / cut.width,
        view.height / cut.height,
      ),
    )
  }

  // If only a region is the same, only that region can be somewhere else.
  const regions = found.same < 0.65 || found.inside < 0.65 ? found.regions : undefined
  const { own: likeness, peaks: all } = alike(p, w, found.m, regions)
  const peaks = all.filter(({ near }) => !near)
  const tiny = reduce(p, 24),
    odd = oddness(found.m) > 2
  for (const [across, down] of flips)
    if (odd || symmetric(tiny, across, down))
      peaks.push(...alike(p, w, flipped(found.m, p, across, down), regions).peaks)
  const places = peaks
    .filter(({ v }) => v > likeness - 0.1)
    .sort((a, b) => b.v - a.v)
    .slice(0, most)

  let best = found,
    other: Fit | undefined,
    known: Under | undefined
  // Measured like the others, because the contrast of a cut decides which blocks have detail.
  let { matched, same: agreed } = found
  const tried = [found.m]
  for (const [m, adjust] of [
    ...also.map((m) => [m, true] as const),
    ...places.map(({ m }) => [m, 'doubtful'] as const),
  ]) {
    // Several searches can name the same place.
    const again = tried.some((t) => {
      const { distance, turned } = between(t, m)
      return !turned && distance < 0.05
    })
    if (again) continue
    tried.push(m)
    if (!known) {
      const first = look(found.m, false)
      if (!first) break
      known = seen(first)
      ;({ matched, same: agreed } = first.fit)
    }
    const next = look(m, adjust)
    if (!next) continue
    const { fit } = next
    if (fit.connected < 6 || fit.matched < 0.76 * matched || fit.same < 0.8 * agreed) continue
    const { distance, turned } = between(best.m, fit.m)
    if (!turned && distance < 0.02) continue
    const under = seen(next)
    const { width, height } = own ?? p,
      here = best.regions
    const counts = (i: number) => {
      const x = (((i % width) + 0.5) * p.width) / width,
        y = ((Math.floor(i / width) + 0.5) * p.height) / height
      return within(here, x, y) && within(fit.regions, x, y)
    }
    // Where the pixels agree, a place that holds more of the part is better.
    const more = regions ? 0 : best.inside - fit.inside
    const choice =
      choose(known, under, regions && counts) || (Math.abs(more) > 0.04 ? Math.sign(more) : 0)
    // A symmetric part fits its place in several ways. Take the plainest.
    const same = turned && distance < 0.5
    if (choice > 0 || (choice === 0 && same && oddness(fit.m) >= oddness(best.m))) continue
    if (choice === 0 && !same) {
      other ??= fit
      continue
    }
    if (choice < 0) other = undefined
    best = fit
    known = under
    matched = fit.matched
    agreed = fit.same
  }
  return { best, other }
}
