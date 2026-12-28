import { throwIfAborted } from '../abort.ts'
import { nextTurn } from '../engine/turn.ts'
import { ImageError, invalidInput } from '../errors.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { withInput } from '../inspect/inspect.ts'
import { previewImage } from '../inspect/preview.ts'
import { selectedDataset, selectPlane } from '../inspect/selection.ts'
import { readPixels } from '../pipeline.ts'
import type { Source } from '../sheet/read.ts'
import { decide, unchanged } from './elsewhere.ts'
import { features, type Gray, reduce } from './features.ts'
import { around, moved, placements, point } from './fit.ts'
import { uncertain } from './isolated.ts'
import { ambiguous, type Picture, type Result, result, sizeIn, tooLittle } from './match.ts'
import { rescale, verify } from './verify.ts'

/** Cuts an area out, and gives it a fixed mean and spread of the brightness. */
function cut(g: Gray, { x, y, width, height }: ReturnType<typeof around>): Gray {
  const data = new Uint8ClampedArray(width * height)
  let sum = 0,
    squares = 0
  for (let j = 0, k = 0; j < height; j++)
    for (let i = (y + j) * g.width + x, end = i + width; i < end; i++, k++) {
      const v = Number(g.data[i])
      data[k] = v
      sum += v
      squares += v * v
    }
  const mean = sum / data.length,
    gain = 50 / (Math.sqrt(squares / data.length - mean * mean) + 8)
  for (let k = 0; k < data.length; k++) data[k] = (Number(data[k]) - mean) * gain + 128
  return { width, height, data: new Uint8Array(data.buffer) }
}

/** Searches the closer view of a large picture for a small part. */
export async function search(p: Picture, view: Picture, signal?: AbortSignal) {
  const part = cut(p, { ...p, x: 0, y: 0 })
  const kept = unchanged(part, view, ...sizeIn(view, p, view))
  if (kept?.other) return ambiguous
  if (kept) return result({ ...p, ...kept.near }, view, kept.best, false)
  const sizes = []
  for (let side = Math.max(p.width, p.height); side > 60; side /= 2) {
    const small = reduce(part, side)
    sizes.push({ small, own: features(small, 400) })
  }
  if (!sizes[0]) return
  // A place needs three corners.
  if (sizes[0].own.count < 3) return tooLittle
  const tries = []
  for (let y = 0; !y || y < view.height - 96; y += 704)
    for (let x = 0; !x || x < view.width - 96; x += 704) {
      await nextTurn()
      throwIfAborted(signal)
      const width = Math.min(800, view.width - x),
        height = Math.min(800, view.height - y)
      // A small part needs corners as close together as its own.
      const corners = features(cut(view, { x, y, width, height }), 9000)
      for (const { small, own } of sizes)
        for (const mirror of [false, true]) {
          const candidates = placements(own, corners, mirror)
          const { count, scales, affine } = candidates.first
          if (count < 3) continue
          tries.push({ rank: scales + count / 1000, small, m: moved(affine, x, y) })
          // Two copies can fall inside the same tile.
          const other = candidates.second
          if (other && other.count >= 3)
            tries.push({ rank: other.scales + other.count / 1000, small, m: moved(other.m, x, y) })
        }
    }
  const places = []
  // The corners of the right place also agree about its size, so it comes first.
  for (const { small, m } of tries.sort((a, b) => b.rank - a.rank).slice(0, 8)) {
    const { width: w, height: h } = small
    const area = around([point(m, 0, 0), point(m, w, 0), point(m, 0, h), point(m, w, h)], 8, view)
    if (Math.min(area.width, area.height) < 36) continue
    const near = reduce(part, 1.25 * Math.max(w, h) * Math.hypot(m.a, m.c))
    const at = rescale(moved(m, -area.x, -area.y), near.width / w, near.height / h, 1, 1)
    const fit = verify(near, cut(view, area), at)
    if (fit.same >= 0.5 && fit.connected > 5) {
      const found = { ...fit, m: moved(fit.m, area.x, area.y) }
      const place = result({ ...p, ...near }, view, found, false)
      places.push({ place, near, found })
    }
  }
  const [first] = places.sort((a, b) => b.place.same - a.place.same)
  // Few corners say little. Without a place, chance alone lines up ten corners at most.
  if (!first)
    return Number(sizes.at(-1)?.own.count) < 16 || Number(tries[0]?.rank) > 12
      ? tooLittle
      : undefined
  const { place, near, found } = first
  // Another place that the corners name, or that has the same pixels.
  const also = places
    .slice(1)
    .map((o) => rescale(o.found.m, near.width / o.near.width, near.height / o.near.height, 1, 1))
  const { best, other } = decide(near, view, found, also)
  if (other) return ambiguous
  // A place that a few blocks decide can be off by a third of the part.
  if (best.share < 0.1) return tooLittle
  return best === found ? place : result({ ...p, ...near }, view, best, false)
}

/** Says how small a part this view could still show, and whether this part can be smaller. */
export function limited(p: Picture, w: Picture, first: Result): Result {
  const { originalWidth: width = 0, originalHeight: height = 0 } = p,
    { originalWidth: W = 0, originalHeight: H = 0 } = w
  const zoom = Math.max(W / w.width, H / w.height),
    least = Math.ceil(120 * zoom)
  const missed = `A copy smaller than ${least} pixels could be missed.`
  if (Math.sqrt(width * height) < least && W * H > 9 * width * height)
    return zoom > 1
      ? {
          answer: 'unclear',
          reason: `Searched at 1/${zoom.toFixed(1)} of its size. ${missed} Search a region with \`whole: { region }\`.`,
        }
      : uncertain()
  return first.answer === 'no' ? { ...first, reason: `${first.reason} ${missed}` } : first
}

// The whole is read once more, into at most this many gray pixels.
const area = 20_000_000

/** Round both edges in display order. The last band can be shorter than half a pixel. */
export function outputBand(
  y: number,
  bottom: number,
  source: number,
  height: number,
  flip: boolean,
) {
  const top = Math.round(((flip ? source - bottom : y) * height) / source)
  const end = Math.round(((flip ? source - y : bottom) * height) / source)
  return end > top ? { top, height: end - top } : undefined
}

/**
 * Reads the whole again with more pixels, if it has more. A photo passes once from top to bottom.
 * Other pictures are read in bands of whole tiles, from the smallest level that is large enough.
 */
export async function closerView(
  w: Picture,
  { input, options }: Source,
  platform: FormatPlatform,
): Promise<Picture | undefined> {
  const { display, originalWidth: W = 0, originalHeight: H = 0 } = w
  const scale = Math.min(1, Math.sqrt(area / (W * H)))
  const width = Math.floor(W * scale),
    height = Math.floor(H * scale)
  if (!display || height < 1 || width < 1.3 * w.width) return
  const view = { ...w, width, height, data: new Uint8Array(width * height) }
  const read = withInput(
    input,
    options,
    async (session) => {
      let plane = { x: 0, y: 0, width: W, height: H },
        rows = H
      let choice = options
      if (display.method !== 'image') {
        const dataset = await selectedDataset(session, options)
        const { request } = selectPlane(session, dataset, options, view)
        plane = request
        const row = (await dataset.storage?.plane(request))?.tile[1] ?? 1
        // Whole tiles, so that none is decoded twice.
        rows = Math.ceil((1 << 22) / plane.width / row) * row
        if (Math.min(rows, plane.height) * plane.width > area) return
        choice = {
          ...options,
          level: request.resolutionLevel,
          // Every band needs the same black and white.
          ...(display.method === 'percentile' && { range: [display.min, display.max] }),
        }
      }
      for (let y = 0; y < plane.height; y += rows) {
        throwIfAborted(options.signal)
        const bottom = Math.min(plane.height, y + rows)
        const band = outputBand(y, bottom, plane.height, height, 'flipY' in display)
        if (!band) continue
        const { image } = await previewImage(
          session,
          choice === options
            ? options
            : {
                ...choice,
                region: { x: plane.x, y: plane.y + y, width: plane.width, height: bottom - y },
              },
          platform,
          plane,
        )
        const { result } = await image
          .to8Bit()
          .flatten({ background: '#ffffff' })
          .grayscale()
          .resize({ width, height: band.height, fit: 'fill', kernel: 'mitchell' })
          [readPixels]({ ...options, compare: true })
        if (image.damage) throw invalidInput(image.damage.message)
        if (result) view.data.set(result.data, band.top * width)
      }
      return true
    },
    await platform.formats.discover(),
  )
  // The first view was read. If the second one takes too much, the limit of the first is the answer.
  const complete = await read.catch((error: unknown) => {
    if (!(error instanceof ImageError) || error.code !== 'LIMIT_EXCEEDED') throw error
  })
  return complete ? view : undefined
}
