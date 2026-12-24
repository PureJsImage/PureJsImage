import { blur, type Gray, reduce } from './features.ts'
import { around, inverse, type Matrix, moved, point } from './fit.ts'
import { type Region, rescale, sample, snapped, verify } from './verify.ts'

type Fit = Omit<ReturnType<typeof verify>, 'm'> & { m: Matrix }

const cornersOf = (m: Matrix, { width, height }: Gray) => [
  point(m, 0, 0),
  point(m, width, 0),
  point(m, width, height),
  point(m, 0, height),
]

const within = (regions: readonly Region[], x: number, y: number) =>
  regions.some((r) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height)

function spread(values: Float64Array) {
  let a = 0,
    aa = 0
  for (const v of values) {
    a += v
    aa += v * v
  }
  return aa / values.length - (a / values.length) ** 2
}

/** Takes samples of the part where it lies at `m`, in a view of the whole. */
function samples(
  p: Gray,
  w: Gray,
  m: Matrix,
  regions: readonly Region[] | undefined,
  side: number,
  count: number,
) {
  const area = around(cornersOf(m, p), 0, w),
    view = reduce(w, side)
  const sx = view.width / w.width,
    sy = view.height / w.height
  const small = reduce(p, Math.hypot(m.a, m.c) * sx * Math.max(p.width, p.height))
  const px = small.width / p.width,
    py = small.height / p.height
  const back = inverse(rescale(m, px, py, sx, sy))
  const step = Math.ceil((Math.max(area.width, area.height) * sx) / count)
  const values: number[] = [],
    places: number[] = []
  let left = view.width,
    right = 0,
    top = view.height,
    bottom = 0
  // At even distances, all samples could fall on the same spot of a pattern.
  const mixed = (i: number) => Math.imul(i + 1, 2654435761) >>> 0
  const endX = Math.min(view.width, (area.x + area.width) * sx),
    endY = Math.min(view.height, (area.y + area.height) * sy)
  let cell = 0
  for (let row = Math.floor(area.y * sy); row < endY; row += step)
    for (let column = Math.floor(area.x * sx); column < endX; column += step) {
      const random = mixed(cell++)
      const x = column + ((random >>> 8) % step),
        y = row + ((random >>> 20) % step)
      if (x >= endX || y >= endY) continue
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
  // The first samples come from everywhere in the part, so that they can rule out most offsets.
  const order = Uint32Array.from(values.keys()).sort((a, b) => mixed(a) - mixed(b))
  const first = Float64Array.from(order, (i) => values[i] ?? 0)
  // On a mostly plain part, they need more samples to see something.
  const least = spread(first) / 2
  let few = 32
  while (few < first.length && spread(first.subarray(0, few)) < least) few *= 2
  return {
    view,
    sx,
    sy,
    values: first,
    few,
    places: Int32Array.from(order, (i) => places[i] ?? 0),
    // How far the samples can move.
    west: -left,
    east: view.width - 1 - right,
    north: -top,
    south: view.height - 1 - bottom,
  }
}
type Samples = ReturnType<typeof samples>

/** Correlates the samples with the view at every offset in a rectangle, and lists the peaks. */
function slide(
  { view, values, few, places, west, east, north, south }: Samples,
  least: number,
  { x, y, reach }: { x: number; y: number; reach: number },
) {
  const { data, width } = view,
    n = values.length
  const left = Math.max(west, x - reach),
    top = Math.max(north, y - reach)
  const columns = Math.min(east, x + reach) - left + 1,
    rows = Math.min(south, y + reach) - top + 1
  if (n < 24 || columns < 1 || rows < 1) return { score: () => 0, peaks: [] }
  const scores = new Float32Array(columns * rows)
  for (let row = 0, k = 0; row < rows; row++)
    for (let offset = (top + row) * width + left, end = offset + columns; offset < end; offset++) {
      let a = 0,
        b = 0,
        aa = 0,
        bb = 0,
        ab = 0
      for (let i = 0; i < n; i++) {
        const q = values[i] ?? 0,
          r = data[(places[i] ?? 0) + offset] ?? 0
        a += q
        b += r
        aa += q * q
        bb += r * r
        ab += q * r
        const m = i + 1
        if (m !== few && m !== n) continue
        const likeness = (ab * m - a * b) / Math.sqrt((aa * m - a * a) * (bb * m - b * b) + 1)
        if (likeness < 0.5) break
        if (m === n) scores[k] = likeness
      }
      k++
    }
  const score = (x: number, y: number) =>
    x >= left && y >= top && x < left + columns && y < top + rows
      ? (scores[(y - top) * columns + x - left] ?? 0)
      : 0
  const peaks = []
  for (let y = top; y < top + rows; y++)
    for (let x = left; x < left + columns; x++) {
      const v = score(x, y)
      if (v < least) continue
      let highest = true
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++) {
          const other = score(x + i, y + j)
          if (other > v || (other === v && (j < 0 || (j === 0 && i < 0)))) highest = false
        }
      if (highest) peaks.push({ v, x, y })
    }
  return { score, peaks: peaks.sort((a, b) => b.v - a.v) }
}

/**
 * Slides the part over the whole, with the size and turn that it has at `m`, and lists where it
 * looks most alike. Corners cannot tell: in a pattern each of them has many equal partners, so
 * every place gets only a few of the votes. A small view names the places, and then the pixels of
 * the whole tell where exactly they are and how much they look alike.
 */
function alike(p: Gray, w: Gray, m: Matrix, regions?: readonly Region[]) {
  const { width, height } = around(cornersOf(m, p), 0, w)
  const long = Math.max(w.width, w.height)
  // The part gets at least 20 pixels, and the whole at least 200.
  const rough = samples(p, w, m, regions, Math.max(200, (20 * long) / Math.max(width, height)), 20),
    fine = samples(p, w, m, regions, long, 40)
  const { sx, sy } = rough
  const reach = Math.ceil(1.5 / sx)
  const peaks = []
  for (const { x, y } of slide(rough, 0.6, { x: 0, y: 0, reach: long }).peaks.slice(0, 64)) {
    const { score, peaks: tops } = slide(fine, 0.7, {
      x: Math.round(x / sx),
      y: Math.round(y / sy),
      reach,
    })
    const [top] = tops
    if (!top) continue
    const { v } = top
    // The top of a parabola through the neighbors is the place between two pixels. Equal pixels
    // need none.
    const between = (a: number, b: number) =>
      a && b && v < 0.9999 ? (a - b) / (2 * (a - 2 * v + b)) : 0
    const dx = top.x + between(score(top.x - 1, top.y), score(top.x + 1, top.y)),
      dy = top.y + between(score(top.x, top.y - 1), score(top.x, top.y + 1))
    peaks.push({ v, near: Math.hypot(dx, dy) * sx < 1.5, m: moved(m, dx, dy) })
  }
  return {
    own: slide(fine, 0, { x: 0, y: 0, reach: 0 }).score(0, 0),
    peaks: peaks.sort((a, b) => b.v - a.v),
  }
}

/**
 * Looks a quarter of the part to each of four sides for the place that looks most like `m`. A part
 * with only straight edges fits all along them, and those places have no peak.
 */
function beside(p: Gray, w: Gray, m: Matrix, regions?: readonly Region[]) {
  const { width, height } = around(cornersOf(m, p), 0, w)
  const fine = samples(p, w, m, regions, Math.max(w.width, w.height), 40)
  const least = slide(fine, 0, { x: 0, y: 0, reach: 0 }).score(0, 0) - 0.005,
    aside = Math.ceil(Math.min(width, height) / 4),
    reach = aside >> 1
  return [
    { x: aside, y: 0, reach },
    { x: -aside, y: 0, reach },
    { x: 0, y: aside, reach },
    { x: 0, y: -aside, reach },
  ].flatMap((area) => {
    const [top] = slide(fine, Math.max(0.7, least), area).peaks
    return top ? [moved(m, top.x, top.y)] : []
  })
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
const most = 6,
  // In a pattern, places between the right ones can come first.
  limit = 16

/**
 * Verifies a position that is probably right to the pixel. An adjustment can bend such a position,
 * so it stays if `enough` blocks are the same, and otherwise the adjustment must fit better. Without
 * `enough`, both pictures have all their pixels, and those of a cut lie on those of the whole.
 */
export function confirm(part: Gray, whole: Gray, m: Matrix, enough?: number) {
  let grid = enough ? undefined : snapped(part, m)
  if (grid) {
    // A pixel to the side can look the same to the blocks.
    const all = samples(part, whole, grid, undefined, Math.max(whole.width, whole.height), 128)
    const { score, peaks } = slide(all, 0, { x: 0, y: 0, reach: 1 })
    const [top] = peaks
    if (top && top.v > score(0, 0)) grid = moved(grid, top.x, top.y)
  }
  const fit = verify(part, whole, grid ?? m, false)
  if (fit.same >= (enough ?? (grid ? 0.97 : 2))) return fit
  const adjusted = verify(part, whole, m, 'doubtful')
  return adjusted.quality > fit.quality ? adjusted : fit
}

/** Measures one place, cut out of the whole. */
function look(p: Gray, w: Gray, m: Matrix, adjust: boolean | 'doubtful', enough = 0.97) {
  const area = around(cornersOf(m, p), 4 + Math.ceil(4 * Math.hypot(m.a, m.c)), w)
  if (Math.min(area.width, area.height) < 24) return
  const { x, y } = area
  const cut = { ...area, data: new Uint8Array(area.width * area.height) }
  for (let row = 0; row < area.height; row++) {
    const from = (y + row) * w.width + x
    cut.data.set(w.data.subarray(from, from + area.width), row * area.width)
  }
  const at = moved(m, -x, -y)
  // The slide names most places to the pixel.
  const fit = adjust === 'doubtful' ? confirm(p, cut, at, enough) : verify(p, cut, at, adjust)
  return { fit: { ...fit, m: moved(fit.m, x, y) }, at: fit.m, cut }
}

/**
 * Looks for other places with the pixels, also for reflections of the part. Returns the place that
 * fits best, and another one if no visible difference between the two speaks for either.
 */
export function decide(p: Gray, w: Gray, found: Fit, also: readonly Matrix[] = []) {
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
    .slice(0, limit)

  let best = found,
    other: Fit | undefined,
    known: Under | undefined
  // Measured like the others, because the contrast of a cut decides which blocks have detail.
  let { matched, same: agreed } = found
  const tried = [found.m]
  type Try = [m: Matrix, adjust: true | 'doubtful', equal: boolean]
  const sides = (m: Matrix) => beside(p, w, m, regions).map((m): Try => [m, 'doubtful', true])
  const tries = [
    ...also.map((m): Try => [m, true, false]),
    ...places.map(({ m, v }): Try => [m, 'doubtful', v > likeness - 0.005]),
    ...sides(found.m),
  ]
  for (const [m, adjust, equal] of tries) {
    // Several searches can name the same place.
    const again = tried.some((t) => {
      const { distance, turned } = between(t, m)
      return !turned && distance < 0.05
    })
    if (again) continue
    if (other && tried.length > most) break
    tried.push(m)
    if (!known) {
      const first = look(p, w, found.m, false)
      if (!first) break
      known = seen(first)
      ;({ matched, same: agreed } = first.fit)
    }
    const next = look(p, w, m, adjust)
    if (!next) continue
    const { fit } = next
    // Where the samples are equal, only visible differences count.
    if (fit.connected < Math.min(6, found.connected)) continue
    if (!equal && (fit.matched < 0.76 * matched || fit.same < 0.8 * agreed)) continue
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
    if (tries.length < 2 * limit) tries.push(...sides(fit.m))
    known = under
    matched = fit.matched
    agreed = fit.same
  }
  return { best, other }
}

/**
 * Finds a cut that kept its turn and its size, which is `width` x `height` in the whole, by its
 * pixels. It can have few corners. Returns the part as it was compared, too.
 */
export function unchanged(part: Gray, w: Gray, width: number, height: number) {
  if (width > w.width || height > w.height) return
  const near = reduce(part, Math.max(width, height))
  const own = { a: width / near.width, b: 0, c: 0, d: height / near.height, tx: 0, ty: 0 }
  for (const { m, v } of alike(near, w, own).peaks.slice(0, most)) {
    // In a small view, thin lines can look different although the pixels are the same.
    const enough = v > 0.995 ? 0.7 : 0.9
    const fit = look(near, w, m, 'doubtful', enough)?.fit
    if (!fit || fit.same < enough || fit.strong < 0.6 * fit.matched) continue
    // A single line of text has no blocks above each other.
    if (fit.connected >= 6 || (v > 0.98 && fit.strong >= 8 && fit.same > 0.95))
      return { near, ...decide(near, w, fit) }
  }
  return
}
