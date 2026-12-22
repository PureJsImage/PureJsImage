import { throwIfAborted } from '../abort.ts'
import { numericTileSourceToTileSource } from '../analysis/tile-source.ts'
import { invalidInput } from '../errors.ts'
import { rec709Luma } from '../luma.ts'
import type { CropOptions } from '../pipeline.ts'
import type { PixelBlock } from '../pixel.ts'
import { rasterSampleBytes } from '../raster.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../scientific/dataset.ts'
import { reverseRows } from '../scientific/north-up.ts'
import {
  type NumericArray,
  type NumericSampleType,
  type NumericTile,
  nativeView,
  resolveNumericTileSource,
} from '../scientific/numeric-tile.ts'
import { writeRasterSample } from '../scientific/samples.ts'
import { type ScalarNoData, scalarNoData, usableScalar } from '../scientific/scalar-no-data.ts'
import type { Block, CheckedStep } from './definitions.ts'
import type { Budget, Grid, Range } from './grid.ts'

const idle = new AbortController().signal
// Reads from here never enter the shared tile cache, so they need no real identity.
const identity = {
  semantic: { kind: 'derived-dataset', domain: 'purejsimage.blocks', sha256: '0'.repeat(64) },
  generation: 0,
} as const

const nativeType = (grid: Grid): NumericSampleType => {
  const { sampleType } = grid.dataset.descriptor
  return sampleType === 'float16' ? 'float32' : sampleType
}
const componentCount = (grid: Grid) => grid.dataset.descriptor.components.length
const pixelBytes = (grid: Grid) => rasterSampleBytes(nativeType(grid)) * componentCount(grid)

/** Read complete rectangles in native byte order. The caller releases each tile. */
export function areaReader(grid: Grid) {
  const source = numericTileSourceToTileSource(resolveNumericTileSource(grid.dataset))
  return async ({ x, y, width, height }: CropOptions, signal: AbortSignal = idle) => {
    const { tile } = await source.readTile({
      address: {
        cacheClass: 'source',
        namespace: 'purejsimage.blocks',
        dataset: identity,
        displayAxes: grid.axes,
        fixedIndices: [],
        resolutionLevel: 0,
        x,
        y,
        width,
        height,
      },
      priority: 'visible',
      signal,
      target: { layout: 'interleaved' },
    })
    return tile
  }
}
type AreaReader = ReturnType<typeof areaReader>

export const whole = ({ width, height }: Grid): CropOptions => ({ x: 0, y: 0, width, height })

/** Split a rectangle into tiles from top to bottom, so a photo is decoded once. */
export function* tilesOf(area: CropOptions, size: number): Generator<CropOptions> {
  const right = area.x + area.width
  const bottom = area.y + area.height
  for (let y = area.y; y < bottom; y += size)
    for (let x = area.x; x < right; x += size)
      yield { x, y, width: Math.min(size, right - x), height: Math.min(size, bottom - y) }
}

/** Grow a rectangle by the neighbours it needs and stay inside the image. */
function around({ width, height }: Grid, area: CropOptions, neighbours: number): CropOptions {
  const x = Math.max(0, area.x - neighbours)
  const y = Math.max(0, area.y - neighbours)
  return {
    x,
    y,
    width: Math.min(width, area.x + area.width + neighbours) - x,
    height: Math.min(height, area.y + area.height + neighbours) - y,
  }
}

const clamp = (value: number, limit: number) => Math.max(0, Math.min(limit - 1, value))

interface Neighbourhood {
  readonly samples: Float64Array
  readonly stride: number
  readonly start: number
}

/**
 * Copy one component and its neighbours into a buffer that holds nothing else. Samples outside
 * the promised neighbours form a border of `guard` samples, so reading there cannot reach another
 * tile and cannot go unnoticed.
 */
function neighbourhood(
  grid: Grid,
  tile: NumericTile,
  area: CropOptions,
  component: number,
  missing: ScalarNoData,
  neighbours: number,
  guard: number,
  border: (index: number) => number,
): Neighbourhood {
  const edge = neighbours + guard
  const stride = area.width + 2 * edge
  const samples = new Float64Array(stride * (area.height + 2 * edge))
  for (let i = 0; i < samples.length; i++) samples[i] = border(i)
  const { data, rowStrideElements, componentCount } = tile
  for (let row = -neighbours; row < area.height + neighbours; row++) {
    const from = (clamp(area.y + row, grid.height) - tile.y) * rowStrideElements + component
    const to = (row + edge) * stride + edge
    for (let column = -neighbours; column < area.width + neighbours; column++) {
      const x = clamp(area.x + column, grid.width) - tile.x
      const value = Number(data[from + x * componentCount])
      samples[to + column] = usableScalar(value, missing) ? value : Number.NaN
    }
  }
  return { samples, stride, start: edge * stride + edge }
}

const checkGuard = 64

/** Run a custom block on every tile that is requested. */
export function customGrid(
  grid: Grid,
  { neighbours, apply }: Block,
  values: CheckedStep['values'],
  budget: Budget,
): Grid {
  const { spatialReference, noDataValue: _missing, ...source } = grid.dataset.descriptor
  const { noData: _marker, ...reference } = spatialReference ?? {}
  // The loop can compute anything, so a unit of the input values may no longer hold.
  const components = source.components.map(({ unit: _unit, ...component }) => component)
  const descriptor = normalizeScientificDatasetDescriptor({
    ...source,
    components,
    sampleType: 'float64',
    ...(spatialReference ? { spatialReference: reference } : {}),
  })
  const read = areaReader(grid)
  const missing = components.map((_, i) => scalarNoData(grid.dataset.descriptor, 0, i))
  const checked = new Set<number>()

  function calculate(tile: NumericTile, area: CropOptions, component: number) {
    const { x, y, width, height } = area
    const run = (guard: number, border: (index: number) => number) => {
      const markers = missing[component] ?? { sample: Number.NaN, spatial: Number.NaN }
      const { samples, stride, start } = neighbourhood(
        grid,
        tile,
        area,
        component,
        markers,
        neighbours,
        guard,
        border,
      )
      const output = new Float64Array(width * height)
      apply(samples, output, values, {
        width,
        height,
        stride,
        start,
        neighbours,
        x,
        y,
        component,
      })
      return output
    }
    const output = run(1, () => Number.NaN)
    if (!checked.has(component)) {
      // Repeat the first tile with a different border and row length. Only samples outside the
      // promised neighbours have moved, so any difference means that the loop read them.
      const again = run(checkGuard, (i) => (i % 2 ? 1e9 : -1e9))
      for (let i = 0; i < output.length; i++) {
        const a = output[i] ?? 0
        const b = again[i] ?? 0
        if (a !== b && !(Number.isNaN(a) && Number.isNaN(b)))
          throw invalidInput(
            `The loop reads more than neighbours: ${neighbours} samples away, or gives a different result each time. Raise "neighbours" to cover every sample it reads.`,
          )
      }
      checked.add(component)
    }
    return output
  }

  const dataset: ScientificDataset = {
    descriptor,
    async *readPlane(input) {
      const { x, y, width, height, signal } = normalizeScientificPlaneReadRequest(descriptor, input)
      const area = { x, y, width, height }
      const needed = around(grid, area, neighbours)
      const count = components.length
      const edge = 2 * (neighbours + checkGuard)
      const bytes =
        needed.width * needed.height * pixelBytes(grid) +
        2 * (width + edge) * (height + edge) * 8 +
        width * height * (count + 2) * 8
      yield await budget.use(bytes, async () => {
        const tile = await read(needed, signal)
        try {
          const data = new Uint8Array(width * height * count * 8)
          const view = new DataView(data.buffer)
          for (const [component, { kind }] of components.entries()) {
            throwIfAborted(signal)
            if (kind === 'alpha') {
              for (let row = 0; row < height; row++)
                for (let column = 0; column < width; column++) {
                  const from =
                    (row + y - tile.y) * tile.rowStrideElements + (column + x - tile.x) * count
                  view.setFloat64(
                    ((row * width + column) * count + component) * 8,
                    Number(tile.data[from + component]),
                  )
                }
              continue
            }
            const output = calculate(tile, area, component)
            for (let i = 0; i < output.length; i++)
              view.setFloat64((i * count + component) * 8, output[i] ?? 0)
          }
          const format = { sampleType: 'float64', channels: count, planar: false } as const
          return { ...area, stride: width * count * 8, format, data }
        } finally {
          tile.release()
        }
      })
    },
  }
  // New values need a new display range.
  const { ranges: _ranges, ...rest } = grid
  return { ...rest, dataset }
}

export const isColor = (grid: Grid) =>
  ['red,green,blue', 'red,green,blue,alpha'].includes(
    grid.dataset.descriptor.components.map(({ kind }) => kind).join(),
  )

/**
 * Turn colors into one gray component, with the same weights and rounding as `grayscale()`. A pixel
 * is missing only when all three colors are, because one color often equals the marker by chance.
 */
export function grayGrid(grid: Grid, budget: Budget): Grid {
  const { spatialReference, noDataValue, components, ...source } = grid.dataset.descriptor
  const color = isColor(grid)
  if (!color && components.length === 1) return grid
  if (!color && !(components.length === 2 && components[1]?.kind === 'alpha'))
    throw invalidInput(
      `Gray needs red, green and blue. This image has ${componentList(components)}. Set "component" in the next step instead.`,
    )
  const { noData, ...reference } = spatialReference ?? {}
  const from = nativeType(grid)
  const integers = !from.startsWith('float')
  // A gray value can equal the marker by chance too, so mark missing pixels with NaN.
  const marked = noDataValue !== undefined || noData !== undefined
  const sampleType = marked || from.endsWith('int64') ? 'float64' : from
  const descriptor = normalizeScientificDatasetDescriptor({
    ...source,
    sampleType,
    components: [{ id: 'gray', name: 'Gray', kind: 'intensity' }],
    ...(spatialReference ? { spatialReference: reference } : {}),
  })
  const read = areaReader(grid)
  const missing = [0, 1, 2].map((c) => scalarNoData(grid.dataset.descriptor, 0, c))
  const bytes = rasterSampleBytes(sampleType)

  function convert({ data, width, height, rowStrideElements, componentCount }: NumericTile) {
    const output = new Uint8Array(width * height * bytes)
    const view = new DataView(output.buffer)
    const usable = (at: number, c: number) => {
      const marker = missing[c]
      return marker !== undefined && usableScalar(Number(data[at + c]), marker)
    }
    for (let row = 0, to = 0; row < height; row++) {
      let at = row * rowStrideElements
      for (let column = 0; column < width; column++, at += componentCount, to += bytes) {
        let value = Number(data[at])
        if (color) value = rec709Luma(value, Number(data[at + 1]), Number(data[at + 2]))
        if (integers) value = Math.round(value)
        if (marked && !usable(at, 0) && !(color && (usable(at, 1) || usable(at, 2))))
          value = Number.NaN
        if (bytes === 1) output[to] = value
        else writeRasterSample(view, to, sampleType, value)
      }
    }
    return output
  }

  const dataset: ScientificDataset = {
    descriptor,
    async *readPlane(input) {
      const { x, y, width, height, signal } = normalizeScientificPlaneReadRequest(descriptor, input)
      const area = { x, y, width, height }
      yield await budget.use(width * height * (pixelBytes(grid) + bytes), async () => {
        const tile = await read(area, signal)
        try {
          const format = { sampleType, channels: 1, planar: false } as const
          return { ...area, stride: width * bytes, format, data: convert(tile) }
        } finally {
          tile.release()
        }
      })
    },
  }
  const { ranges, ...rest } = grid
  return { ...rest, dataset, ...(ranges?.[0] ? { ranges: [ranges[0]] } : {}) }
}

const componentList = (components: Grid['dataset']['descriptor']['components']) =>
  components.map(({ id }, i) => `${i} (${id})`).join(', ')

export interface Measured {
  readonly grid: Grid
  readonly component: number
  /** What was chosen, when the image has more than one value per pixel. */
  readonly used?: string
}

/** Choose the one value per pixel that a step works on. Colors give gray unless a step says more. */
export function measured(grid: Grid, component: number | undefined, budget: Budget): Measured {
  const { components } = grid.dataset.descriptor
  if (component !== undefined) {
    const chosen = components[component]
    if (!chosen)
      throw invalidInput(
        `There is no component ${component}. Choose one of: ${componentList(components)}.`,
      )
    const used = `component ${component}: ${chosen.id}`
    return { grid, component, ...(components.length > 1 ? { used } : {}) }
  }
  if (isColor(grid)) return { grid: grayGrid(grid, budget), component: 0, used: 'gray' }
  if (components.length === 1 || (components.length === 2 && components[1]?.kind === 'alpha'))
    return { grid, component: 0 }
  throw invalidInput(
    `This image has ${components.length} values per pixel and is not a plain color picture. Set "component" to one of: ${componentList(components)}.`,
  )
}

/** Colors keep their channels. Any other image shows its first component in gray. */
export const displayChannels = (grid: Grid) =>
  isColor(grid) ? (componentCount(grid) === 4 ? 4 : 3) : 1

/**
 * Choose what is shown as black and white. Without a known range, take percentiles 1 and 99 of up
 * to 64 small blocks spread over the area, as the inspector preview does for measured samples.
 */
export async function displayRange(
  grid: Grid,
  area: CropOptions,
  signal?: AbortSignal,
  read: AreaReader = areaReader(grid),
): Promise<readonly Range[]> {
  if (grid.ranges) return grid.ranges
  const { descriptor } = grid.dataset
  const shown = isColor(grid) ? 3 : 1
  const side = 32
  const values: number[] = []
  const starts = (from: number, length: number) => {
    const count = Math.min(8, Math.ceil(length / side))
    const last = Math.max(0, length - side)
    return Array.from({ length: count }, (_, i) =>
      count === 1 ? from : from + Math.round((i * last) / (count - 1)),
    )
  }
  const width = Math.min(side, area.width)
  const height = Math.min(side, area.height)
  for (const y of starts(area.y, area.height))
    for (const x of starts(area.x, area.width)) {
      const tile = await read({ x, y, width, height }, signal)
      try {
        for (let c = 0; c < shown; c++) {
          const missing = scalarNoData(descriptor, 0, c)
          for (let row = 0; row < height; row++)
            for (let column = 0; column < width; column++) {
              const at = row * tile.rowStrideElements + column * tile.componentCount + c
              const value = Number(tile.data[at])
              if (usableScalar(value, missing)) values.push(value)
            }
        }
      } finally {
        tile.release()
      }
    }
  const sorted = Float64Array.from(values).sort()
  const at = (percent: number) => sorted[Math.round((percent / 100) * (sorted.length - 1))] ?? 0
  const pairs: readonly Range[] = [
    [at(1), at(99)],
    [at(0), at(100)],
    [at(0), at(0) + 1],
  ]
  const range = pairs.find(([black, white]) => white > black) ?? [0, 1]
  return descriptor.components.map((): Range => range)
}

/** Convert one tile to display bytes. Missing samples are black. */
export function paint(
  grid: Grid,
  tile: NumericTile,
  ranges: readonly Range[],
  output: Uint8Array,
  start: number,
  stride: number,
) {
  const channels = displayChannels(grid)
  const { data, width, height, componentCount, rowStrideElements } = tile
  const bytes =
    data instanceof Uint8Array &&
    componentCount === channels &&
    grid.dataset.descriptor.noDataValue === undefined &&
    ranges.every(([black, white]) => black === 0 && white === 255)
      ? data
      : undefined
  if (bytes) {
    for (let row = 0; row < height; row++) {
      const from = row * rowStrideElements
      output.set(bytes.subarray(from, from + width * channels), start + row * stride)
    }
    return
  }
  for (let channel = 0; channel < channels; channel++) {
    const missing = scalarNoData(grid.dataset.descriptor, 0, channel)
    const [black, white] = ranges[channel] ?? [0, 1]
    const scale = 255 / (white - black)
    for (let row = 0; row < height; row++) {
      let from = row * rowStrideElements + channel
      let to = start + row * stride + channel
      for (let column = 0; column < width; column++) {
        const value = Number(data[from])
        output[to] = usableScalar(value, missing)
          ? Math.max(0, Math.min(255, Math.round((value - black) * scale)))
          : 0
        from += componentCount
        to += channels
      }
    }
  }
}

/** The image that went into `objects`, and the component that was searched. */
export interface Found {
  readonly grid: Grid
  readonly component: number
}

/** Mark object pixels that have a background pixel, or the image border, within `line` pixels. */
function objectEdges(
  { grid, component }: Found,
  tile: NumericTile,
  { x, y, width, height }: CropOptions,
  line: number,
) {
  const missing = scalarNoData(grid.dataset.descriptor, 0, component)
  const stride = width + 2 * line
  const rows = height + 2 * line
  // Padded with background, so an object that touches the image border is closed there.
  const inside = new Uint8Array(stride * rows)
  for (let row = 0; row < tile.height; row++) {
    const from = row * tile.rowStrideElements + component
    const to = (row + tile.y - y + line) * stride + tile.x - x + line
    for (let column = 0; column < tile.width; column++) {
      const value = Number(tile.data[from + column * tile.componentCount])
      if (value !== 0 && usableScalar(value, missing)) inside[to + column] = 1
    }
  }
  // Count object pixels in a sliding window along rows, then along columns.
  const span = 2 * line + 1
  const across = new Uint8Array(width * rows)
  for (let row = 0; row < rows; row++) {
    let count = 0
    for (let column = 0; column < stride; column++) {
      count += inside[row * stride + column] ?? 0
      if (column >= span) count -= inside[row * stride + column - span] ?? 0
      if (column >= span - 1) across[row * width + column - span + 1] = count === span ? 1 : 0
    }
  }
  const edges = new Uint8Array(width * height)
  for (let column = 0; column < width; column++) {
    let count = 0
    for (let row = 0; row < rows; row++) {
      count += across[row * width + column] ?? 0
      if (row >= span) count -= across[(row - span) * width + column] ?? 0
      const top = row - span + 1
      if (top >= 0 && count < span && inside[(top + line) * stride + column + line])
        edges[top * width + column] = 1
    }
  }
  return edges
}

const byteRange: Range = [0, 255]

/** Draw found objects on another image that covers them. */
export function outlineGrid(found: Found, background: Grid, line: number, budget: Budget): Grid {
  const { grid } = found
  const left = grid.x - background.x
  const top = grid.y - background.y
  if (
    left < 0 ||
    top < 0 ||
    left + grid.width > background.width ||
    top + grid.height > background.height
  )
    throw invalidInput('Draw on an image that covers every object.')
  const { noDataValue: _missing, spatialReference, ...source } = grid.dataset.descriptor
  const { noData: _marker, ...reference } = spatialReference ?? {}
  const descriptor = normalizeScientificDatasetDescriptor({
    ...source,
    sampleType: 'uint8',
    components: (['red', 'green', 'blue'] as const).map((kind) => ({ id: kind, kind })),
    ...(spatialReference ? { spatialReference: reference } : {}),
  })
  const readObjects = areaReader(grid)
  const readPicture = areaReader(background)
  const channels = displayChannels(background)
  let ranges: Promise<readonly Range[]> | undefined
  const dataset: ScientificDataset = {
    descriptor,
    async *readPlane(input) {
      const { x, y, width, height, signal } = normalizeScientificPlaneReadRequest(descriptor, input)
      const area = { x, y, width, height }
      const needed = around(grid, area, line)
      ranges ??= displayRange(background, { ...whole(grid), x: left, y: top }, signal, readPicture)
      const range = await ranges
      const bytes =
        needed.width * needed.height * (pixelBytes(grid) + 3) +
        width * height * (pixelBytes(background) + channels + 4)
      yield await budget.use(bytes, async () => {
        const picture = await readPicture({ ...area, x: x + left, y: y + top }, signal)
        const shown = new Uint8Array(width * height * channels)
        try {
          paint(background, picture, range, shown, 0, width * channels)
        } finally {
          picture.release()
        }
        const objects = await readObjects(needed, signal)
        let edges: Uint8Array
        try {
          edges = objectEdges(found, objects, area, line)
        } finally {
          objects.release()
        }
        const data = new Uint8Array(width * height * 3)
        for (let i = 0; i < edges.length; i++) {
          const from = i * channels
          const color = channels === 1 ? 0 : 1
          const drawn = edges[i] === 1
          data[i * 3] = drawn ? 0 : (shown[from] ?? 0)
          data[i * 3 + 1] = drawn ? 255 : (shown[from + color] ?? 0)
          data[i * 3 + 2] = drawn ? 0 : (shown[from + 2 * color] ?? 0)
        }
        const format = { sampleType: 'uint8', channels: 3, planar: false } as const
        return { ...area, stride: width * 3, format, data }
      })
    },
  }
  return { ...grid, dataset, ranges: [byteRange, byteRange, byteRange] }
}

/** Original samples in one typed array. */
export async function collect(grid: Grid, tileSize: number, budget: Budget, signal?: AbortSignal) {
  const { width, height } = grid
  const channels = componentCount(grid)
  const bytes = width * height * pixelBytes(grid)
  budget.reserve(bytes)
  const data = new Uint8Array(bytes)
  const read = areaReader(grid)
  const row = width * pixelBytes(grid)
  for (const area of tilesOf(whole(grid), tileSize)) {
    throwIfAborted(signal)
    const tile = await read(area, signal)
    try {
      const { buffer, byteOffset, BYTES_PER_ELEMENT: size, byteLength } = tile.data
      const from = new Uint8Array(buffer, byteOffset, byteLength)
      for (let y = 0; y < area.height; y++) {
        const start = y * tile.rowStrideElements * size
        data.set(
          from.subarray(start, start + area.width * channels * size),
          (area.y + y) * row + area.x * pixelBytes(grid),
        )
      }
    } finally {
      tile.release()
    }
  }
  const samples: NumericArray = nativeView(data, nativeType(grid))
  return samples
}

/** Display rows for an encoder, one row of tiles at a time. `flipY` starts with the last row. */
export async function* displayRows(
  grid: Grid,
  tileSize: number,
  budget: Budget,
  signal?: AbortSignal,
  flipY = false,
): AsyncGenerator<PixelBlock> {
  const { width, height } = grid
  const channels = displayChannels(grid)
  const format = channels === 1 ? 'gray8' : channels === 3 ? 'rgb8' : 'rgba8'
  const read = areaReader(grid)
  const ranges = await displayRange(grid, whole(grid), signal, read)
  const stride = width * channels
  const bytes = stride * Math.min(height, tileSize)
  budget.reserve(bytes)
  try {
    const bands = Math.ceil(height / tileSize)
    for (let band = 0; band < bands; band++) {
      const y = (flipY ? bands - 1 - band : band) * tileSize
      const rows = Math.min(tileSize, height - y)
      const data = new Uint8Array(stride * rows)
      for (const area of tilesOf({ x: 0, y, width, height: rows }, tileSize)) {
        throwIfAborted(signal)
        const tile = await read(area, signal)
        try {
          paint(grid, tile, ranges, data, area.x * channels, stride)
        } finally {
          tile.release()
        }
      }
      if (flipY) reverseRows(data, stride)
      const top = flipY ? height - y - rows : y
      yield { x: 0, y: top, width, height: rows, stride, format, data }
    }
  } finally {
    budget.available += bytes
  }
}
