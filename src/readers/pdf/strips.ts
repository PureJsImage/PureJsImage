import { throwIfAborted } from '../../abort.ts'
import type { DecodeCounter } from '../../raster.ts'
import type { File } from './file.ts'
import { jpegStrips } from './jpeg.ts'
import type { Figure, Page } from './pages.ts'
import type { Area, Scale } from './pixels.ts'
import { shrink } from './reduced.ts'
import { bad, bound } from './syntax.ts'

export interface Strip {
  owner: Page | Figure['source']
  resources: Figure['resources']
  scale: Scale
  top: number
  data: Uint8Array
  rows: AsyncGenerator<Uint8Array, void>
}

// A scan must hide covered pixels before averaging. A figure keeps its
// opacity separate and can use a reduced IDCT instead.
async function* scan(file: File, fig: Figure, area: Area, scale: Scale, step: number) {
  const x = area.x * scale,
    y = area.y * scale
  const width = Math.min(fig.width - x, area.width * scale)
  const height = Math.min(fig.height - y, area.height * scale)
  for await (const data of jpegStrips(file, fig, 1, { x, y, width, height }, step * scale, true))
    yield await shrink(data, width, data.length / (3 * width), scale, file.budget.turns)
}

/** Keep one full strip for requests that visit neighboring tiles from left to right. */
export async function* readStrips(
  cache: { strips?: Strip },
  file: File,
  fig: Figure,
  page: Page | undefined,
  scale: Scale,
  area: Area,
  channels: 3 | 4,
  counts: DecodeCounter,
  signal?: AbortSignal,
) {
  const owner = page ?? fig.source
  const { x, y, width: w, height: h } = area
  const across = Math.ceil(fig.width / scale),
    down = Math.ceil(fig.height / scale)
  const format = { sampleType: 'uint8', channels, planar: false } as const
  const previous = cache.strips
  delete cache.strips
  const resume =
    previous &&
    previous.owner === owner &&
    previous.resources === fig.resources &&
    previous.scale === scale &&
    y >= previous.top &&
    y <= previous.top + previous.data.length / (across * channels)
  if (previous && !resume) await previous.rows.return()
  const wide = resume || (x === 0 && (w === across || w >= 128))
  const width = wide ? across : w
  const stride = width * channels
  const start = wide ? x * channels : 0
  const blend = page && fig.mask && scale > 1
  const cost = fig.mask ? fig.width * scale * 5 + width * (blend ? 3 * scale * scale : 7) : stride
  const step = Math.min(128, Math.floor(Math.min(8 << 20, file.workingBytes / 2) / cost))
  bound(step > 0)
  const own = file.forRead(wide ? undefined : signal)
  const region = { x, y, width, height: (wide ? down : y + h) - y }
  const rows = resume
    ? previous.rows
    : blend
      ? scan(own, fig, region, scale, step)
      : jpegStrips(own, fig, scale, region, step, !!page)
  let top = resume ? previous.top : y
  let data = resume ? previous.data : undefined
  if (!resume) {
    counts.starts++
    counts.tiles += y
  }
  let keep = false
  try {
    for (let row = y; row < y + h; ) {
      throwIfAborted(signal)
      if (!data || row === top + data.length / stride) {
        const part = await rows.next()
        if (part.done || !part.value.length || part.value.length % stride) bad()
        data = part.value
        top = row
        counts.tiles += data.length / stride
      }
      const take = Math.min(y + h, top + data.length / stride) - row
      const offset = (row - top) * stride + start
      throwIfAborted(signal)
      yield {
        x,
        y: row,
        width: w,
        height: take,
        stride,
        format,
        data: data.subarray(offset, offset + (take - 1) * stride + w * channels),
      }
      row += take
    }
    if (wide && data && !cache.strips) {
      cache.strips = { owner, resources: fig.resources, scale, top, data, rows }
      keep = top + data.length / stride < down
    }
  } finally {
    if (!keep) await rows.return()
  }
}
