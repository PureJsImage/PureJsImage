import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import type { ImageCodec } from '../codec.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { createImageLibraryForPlatform } from '../image-core.ts'
import { InspectionError, type Session, withInput } from '../inspect/inspect.ts'
import type { PreviewPlatform } from '../inspect/preview.ts'
import type { SelectionOptions } from '../inspect/selection.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import type { OperationJsonObject } from '../operations/descriptor.ts'
import type { CropOptions } from '../pipeline.ts'
import type { ScientificAxisDescriptor, ScientificDataset } from '../scientific/dataset.ts'
import { storesSouthFirst } from '../scientific/north-up.ts'
import {
  type DirectNumericTileDataset,
  type NumericArray,
  type NumericSampleType,
  resolveNumericTileSource,
} from '../scientific/numeric-tile.ts'
import type { ImageInput } from '../source.ts'
import { type CheckedStep, namedReads, stepFailure } from './definitions.ts'
import { analysisGraph, sourceRectangle } from './graph.ts'
import { Budget, checkSelection, type Grid, openSource } from './grid.ts'
import type { Table } from './table.ts'
import {
  collect,
  customGrid,
  displayChannels,
  displayRows,
  type Found,
  grayGrid,
  measured,
  outlineGrid,
  whole,
} from './tiles.ts'

/** Everything needed to open the input again. A chain keeps this and never keeps a file open. */
export interface Input {
  readonly select: SelectionOptions
  /** Side of the square tiles. Only tests set it, because the result must not depend on it. */
  readonly tileSize?: number
  resolve(options: SelectionOptions): Promise<{ input: ImageInput; options: InspectionOptions }>
  platform(): Promise<PreviewPlatform>
}

export interface PixelsResult {
  readonly width: number
  readonly height: number
  /** Sample `c` of pixel `x, y` is `data[(y * width + x) * components.length + c]`. */
  readonly data: NumericArray
  readonly sampleType: NumericSampleType
  readonly components: readonly {
    readonly id: string
    readonly unit?: string
    /** Stored numbers that mean "nothing was measured here". NaN always means it. */
    readonly missing?: readonly (number | bigint)[]
  }[]
  /** Horizontal and vertical axis with their units and coordinates. */
  readonly axes: readonly ScientificAxisDescriptor[]
  /** The area covered, in full-resolution pixels of the source image. */
  readonly region: Readonly<CropOptions>
}

export interface FileOptions {
  /** Defaults to png. */
  readonly format?: 'png' | 'jpeg' | 'webp'
  /** JPEG or WebP quality from 1 to 100. Defaults to 82. With maxBytes this is the highest tried. */
  readonly quality?: number
  /** Lower the JPEG or WebP quality until the file fits. Fail if it cannot fit. */
  readonly maxBytes?: number
}

export interface FileResult {
  readonly bytes: Uint8Array
  readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  readonly width: number
  readonly height: number
  /** Quality used for a JPEG or WebP. */
  readonly quality?: number
}

/** `used` says which value of each pixel a step took, when there was a choice. */
type Value = { readonly used?: string } & (
  | { readonly kind: 'image'; readonly grid: Grid }
  | { readonly kind: 'objects'; readonly found: Found; readonly connectivity: number }
  | { readonly kind: 'statistics'; readonly grid: Grid; readonly component: number }
)

const mib = 1024 * 1024
const widestLine = 64
const number = (values: OperationJsonObject, name: string) => Number(values[name])

/** Report errors from lazy pixels under the step that computes them. */
function named(step: number, block: string, dataset: ScientificDataset): DirectNumericTileDataset {
  const source = resolveNumericTileSource(dataset)
  return {
    descriptor: dataset.descriptor,
    readPlane: (request) => namedReads(step, block, dataset.readPlane(request)),
    numericTileSource: {
      ...source,
      readNumericTiles: (request) => namedReads(step, block, source.readNumericTiles(request)),
    },
  }
}

/** Convert a full-resolution rectangle to pixels of this grid. */
function gridRectangle(grid: Grid, { x, y, width, height }: CropOptions): CropOptions {
  const cover = sourceRectangle(grid, whole(grid))
  const right = cover.x + cover.width
  const bottom = cover.y + cover.height
  if (x < cover.x || y < cover.y || x + width > right || y + height > bottom)
    throw invalidInput(
      `The region is outside the image. Here x runs from ${cover.x} to ${right} and y from ${cover.y} to ${bottom}, in full-resolution pixels.`,
    )
  const left = Math.max(0, Math.floor(x / grid.scaleX) - grid.x)
  const top = Math.max(0, Math.floor(y / grid.scaleY) - grid.y)
  return {
    x: left,
    y: top,
    width: Math.min(grid.width, Math.ceil((x + width) / grid.scaleX) - grid.x) - left,
    height: Math.min(grid.height, Math.ceil((y + height) / grid.scaleY) - grid.y) - top,
  }
}

/** Pixels that the steps together read above and below one tile. */
function readMargin(steps: readonly CheckedStep[], line: number) {
  let margin = 0
  for (const { block, values, custom } of steps) {
    if (block === 'blur') margin += Math.ceil(3 * number(values, 'sigma'))
    if (block === 'outline') margin += Math.max(line, number(values, 'width'))
    margin += custom?.neighbours ?? 0
  }
  return margin
}

export interface Evaluation {
  readonly session: Session
  readonly select: SelectionOptions
  readonly platform: PreviewPlatform
  readonly budget: Budget
  readonly tileSize: number
  readonly signal: AbortSignal | undefined
  /** The complete selected plane, and the part chosen in `open`. */
  readonly source: Grid
  readonly opened: Grid
  /** Pictures show the last row at the top, because the file stores its southern row first. */
  readonly flipY: boolean
  /** One value per step. */
  readonly values: readonly Value[]
  measure(index: number): Promise<{ table: Table; labels?: Grid }>
}

/**
 * Open the input, connect the steps and use the result. Everything is closed again on success,
 * failure and abort. Set `shown` when the result is drawn at that size, so that outlines are wide
 * enough to stay visible.
 */
export async function evaluate<T>(
  { select: selected, resolve, platform: load, tileSize: side }: Input,
  steps: readonly CheckedStep[],
  signal: AbortSignal | undefined,
  work: (evaluation: Evaluation) => Promise<T>,
  shown?: number,
): Promise<T> {
  const lifetime = combineAbortSignals(selected.signal, signal)
  const select = { ...selected, ...(lifetime ? { signal: lifetime } : {}) }
  throwIfAborted(lifetime)
  const input = await resolve(select)
  return withInput(input.input, input.options, async (session) => {
    const platform = await load()
    // Half of the limit goes to the operations and their tiles. The other half holds photo rows,
    // the tiles of custom blocks and outlines, and the output.
    const total = session.inspection.limits.maxWorkingBytes
    const budget = new Budget(Math.floor(total / 2))
    const tileSize = side ?? (total < 32 * mib ? 128 : 256)
    const graph = analysisGraph(Math.floor(total / 2), tileSize, lifetime)
    let close = async () => {}
    try {
      const margin = readMargin(steps, shown ? widestLine : 1)
      const settings = { platform, budget, tileSize, margin }
      const opened = await openSource(session, select, settings).catch((error: unknown) => {
        throwIfAborted(lifetime)
        throw error instanceof InspectionError ? error : stepFailure(0, 'open', error)
      })
      close = opened.close
      const { grid: source, region } = opened
      const first = region ? await graph.crop(source, region) : source
      const images = new Map([['source', first]])
      const values: Value[] = []
      let current: Value = { kind: 'image', grid: first }

      const connect = async (step: CheckedStep, index: number): Promise<Value> => {
        const { block, values, custom } = step
        const image = (grid: Grid): Value => ({
          kind: 'image',
          grid: { ...grid, dataset: named(index + 1, block, grid.dataset) },
        })
        if (block === 'outline') {
          const background = images.get(String(values.on))
          if (current.kind !== 'objects' || !background)
            throw invalidInput('outline needs found objects and an image')
          const { width, height } = current.found.grid
          const line = shown ? Math.min(widestLine, Math.ceil(Math.max(width, height) / shown)) : 1
          const drawn = Math.max(line, number(values, 'width'))
          return image(outlineGrid(current.found, background, drawn, budget))
        }
        if (current.kind !== 'image') throw invalidInput(`${block} needs an image`)
        const { grid } = current
        if (custom) return image(customGrid(grid, custom, values, budget))
        if (block === 'region') {
          const rectangle = {
            x: number(values, 'x'),
            y: number(values, 'y'),
            width: number(values, 'width'),
            height: number(values, 'height'),
          }
          return image(await graph.crop(grid, gridRectangle(grid, rectangle)))
        }
        if (block === 'gray') return image(grayGrid(grid, budget))
        const chosen = 'component' in values ? number(values, 'component') : undefined
        const { grid: input, component, used } = measured(grid, chosen, budget)
        const base = used ? { used } : {}
        if (block === 'blur') {
          const sigma = number(values, 'sigma')
          return { ...base, ...image(await graph.blur(input, sigma, component)) }
        }
        if (block === 'threshold') {
          const mode = 'above' in values ? 'above' : 'below'
          const value = number(values, mode)
          return { ...base, ...image(await graph.threshold(input, mode, value, component)) }
        }
        if (block === 'objects')
          return {
            ...base,
            kind: 'objects',
            found: { grid: input, component },
            connectivity: number(values, 'connectivity'),
          }
        return { ...base, kind: 'statistics', grid: input, component }
      }

      for (const [index, step] of steps.entries()) {
        try {
          current = await connect(step, index)
        } catch (error) {
          throwIfAborted(lifetime)
          throw stepFailure(index + 1, step.block, error)
        }
        values.push(current)
        if (step.name && current.kind === 'image') images.set(step.name, current.grid)
      }

      return await work({
        session,
        select,
        platform,
        budget,
        tileSize,
        signal: lifetime,
        source,
        opened: first,
        flipY: storesSouthFirst(source.dataset.descriptor, source.axes),
        values,
        async measure(index) {
          const value = values[index]
          const block = steps[index]?.block ?? ''
          try {
            if (value?.kind === 'statistics')
              return { table: await graph.statistics(value.grid, value.component) }
            if (value?.kind !== 'objects') throw invalidInput('This step measures nothing')
            const { grid, component } = value.found
            const { table, labels } = await graph.objects(grid, value.connectivity, component)
            return { table, labels: { ...grid, dataset: labels } }
          } catch (error) {
            throwIfAborted(lifetime)
            throw stepFailure(index + 1, block, error)
          }
        },
      })
    } catch (error) {
      throwIfAborted(lifetime)
      throw error
    } finally {
      try {
        await graph.close()
      } finally {
        await close()
      }
    }
  })
}

/** Check the selection against the file headers. No pixels are read. */
export async function checkInput({ select, resolve }: Input) {
  const { input, options } = await resolve(select)
  await withInput(input, options, (session) => checkSelection(session, select))
}

export const readTable = (input: Input, steps: readonly CheckedStep[], signal?: AbortSignal) =>
  evaluate(input, steps, signal, async ({ measure }) => (await measure(steps.length - 1)).table)

function lastImage({ values, opened }: Evaluation) {
  const last = values.at(-1)
  if (!last) return opened
  if (last.kind !== 'image') throw invalidInput('The last step gives no image')
  return last.grid
}

export const readPixels = (input: Input, steps: readonly CheckedStep[], signal?: AbortSignal) =>
  evaluate(input, steps, signal, async (evaluation): Promise<PixelsResult> => {
    const grid = lastImage(evaluation)
    const { sampleType, components, axes } = grid.dataset.descriptor
    try {
      return {
        width: grid.width,
        height: grid.height,
        data: await collect(grid, evaluation.tileSize, evaluation.budget, evaluation.signal),
        sampleType: sampleType === 'float16' ? 'float32' : sampleType,
        components: components.map(({ id, unit }) => ({ id, ...(unit ? { unit } : {}) })),
        axes,
        region: sourceRectangle(grid, whole(grid)),
      }
    } catch (error) {
      throwIfAborted(evaluation.signal)
      throw stepFailure(steps.length, steps.at(-1)?.block ?? 'open', error)
    }
  })

/** Give the existing encoders a picture that is computed row by row. */
function gridCodec(grid: Grid, { budget, tileSize, signal, flipY }: Evaluation): ImageCodec {
  const { width, height } = grid
  const channels = displayChannels(grid)
  const mimeType = 'application/octet-stream'
  return {
    format: 'blocks',
    mimeTypes: [mimeType],
    minimumBytes: 0,
    detect: () => true,
    async metadata() {
      return { width, height, format: 'blocks', mimeType, hasAlpha: channels === 4, channels }
    },
    async createDecoder() {
      return {
        width,
        height,
        pixelFormat: channels === 1 ? 'gray8' : channels === 3 ? 'rgb8' : 'rgba8',
        capabilities: {
          sequential: true,
          regionDecode: false,
          scaledDecode: false,
          progressive: false,
        },
        decode: () => displayRows(grid, tileSize, budget, signal, flipY),
      }
    },
  }
}

async function outputCodec(format: 'png' | 'jpeg' | 'webp') {
  if (format === 'png') return (await import('../codec-entries/png.ts')).pngCodec
  if (format === 'jpeg') return (await import('../codec-entries/jpeg.ts')).jpegCodec
  return (await import('../codec-entries/webp.ts')).webpCodec
}

const tooLarge = (reason: string, others: string) =>
  limitExceeded(
    `${reason} Raise maxBytes${others ? `, choose a smaller region or use ${others}` : ' or choose a smaller region'}.`,
  )

async function encode(
  evaluation: Evaluation,
  { format = 'png', quality = 82, maxBytes }: FileOptions,
): Promise<FileResult> {
  const { platform, budget, signal, session, flipY } = evaluation
  const grid = lastImage(evaluation)
  const { width, height } = grid
  const options = signal ? { signal } : {}
  const { maxPixels, maxDecodedBytes } = session.inspection.limits
  const limits = { maxPixels, maxDecodedBytes }
  const output = await outputCodec(format)
  const library = createImageLibraryForPlatform([gridCodec(grid, evaluation), output], platform)
  let picture = await library.open(new Uint8Array(1), { ...options, limits })
  if (maxBytes !== undefined && format !== 'png') {
    // Every quality that is tried needs all rows again. Compute them once.
    const channels = displayChannels(grid)
    const stride = width * channels
    budget.reserve(stride * height)
    const data = new Uint8Array(stride * height)
    for await (const rows of displayRows(grid, evaluation.tileSize, budget, signal, flipY))
      data.set(rows.data, rows.y * stride)
    const pixelFormat = channels === 1 ? 'gray8' : channels === 3 ? 'rgb8' : 'rgba8'
    picture = library.fromRaw(data, {
      width,
      height,
      format: pixelFormat,
      limits: { ...limits, maxInputBytes: data.length },
      ownership: 'borrow',
      ...options,
    })
  }
  if (format === 'png') {
    const bytes = await picture.png().toBuffer(options)
    if (maxBytes !== undefined && bytes.length > maxBytes)
      throw tooLarge(
        `The PNG has ${bytes.length} bytes and maxBytes is ${maxBytes}.`,
        'webp or jpeg',
      )
    return { bytes, mimeType: 'image/png', width, height }
  }
  const mimeType = format === 'jpeg' ? 'image/jpeg' : 'image/webp'
  const encoded =
    format === 'jpeg'
      ? picture.flatten({ background: '#ffffff' }).jpeg({ quality })
      : picture.webp({ quality })
  if (maxBytes === undefined)
    return { bytes: await encoded.toBuffer(options), mimeType, width, height, quality }
  const { encodeToSize } = await import('../encode-to-size.ts')
  const result = await encodeToSize(encoded, { maxBytes, ...options }).catch((error: unknown) => {
    if (!(error instanceof ImageError) || !error.message.startsWith('No output fit')) throw error
    throw tooLarge(`${error.message}.`, format === 'jpeg' ? 'webp' : '')
  })
  return { bytes: result.data, mimeType, width, height, quality: result.quality }
}

export const readFile = (
  input: Input,
  steps: readonly CheckedStep[],
  options: FileOptions,
  signal?: AbortSignal,
) =>
  evaluate(input, steps, signal, async (evaluation) => {
    try {
      return await encode(evaluation, options)
    } catch (error) {
      throwIfAborted(evaluation.signal)
      throw stepFailure(steps.length, steps.at(-1)?.block ?? 'open', error)
    }
  })
