import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import {
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
  supportsScientificPlaneRead,
} from './dataset.ts'
import { numericTileSampleOffset, rasterBlockToNumericTile } from './numeric-tile.ts'
import type { ScientificPlaneSelection } from './render.ts'

export interface ScientificValueRequest {
  /** Column on the horizontal display axis, counted from 0. */
  readonly x: number
  /** Row on the vertical display axis, counted from 0. */
  readonly y: number
  /**
   * The same plane selection `measureScientificPlane()` takes. You may leave it out only when
   * the dataset has exactly two axes and can read them in one order.
   */
  readonly plane?: ScientificPlaneSelection
  readonly signal?: AbortSignal
}

const defaultPlane = (dataset: ScientificDataset): ScientificPlaneSelection => {
  const { descriptor } = dataset
  const ids = descriptor.axes.map((axis) => axis.id)
  const [first, second] = ids
  if (ids.length === 2 && first !== undefined && second !== undefined) {
    const forward = supportsScientificPlaneRead(descriptor, [first, second])
    const reverse = supportsScientificPlaneRead(descriptor, [second, first])
    if (forward !== reverse) {
      return { displayAxes: forward ? [first, second] : [second, first], fixedIndices: [] }
    }
  }
  throw invalidInput(
    `readScientificValue needs plane: { displayAxes, fixedIndices } for dataset axes ${ids.join(', ')}`,
  )
}

/**
 * Reads the one stored sample at (x, y) with a single 1 × 1 plane read. The value has the same
 * scaling as `readPlane()` plus `rasterBlockToNumericTile()`, and no-data values are returned as
 * stored. To read many values, read a region with `readPlane()` instead of calling this in a loop.
 */
export const readScientificValue = async (
  dataset: ScientificDataset,
  request: Readonly<ScientificValueRequest>,
): Promise<number> => {
  const { x, y } = request
  if (!Number.isSafeInteger(x) || x < 0 || !Number.isSafeInteger(y) || y < 0) {
    throw invalidInput(`Scientific value position (${x}, ${y}) must be non-negative integers`)
  }
  const { components } = dataset.descriptor
  if (components.length !== 1) {
    throw invalidInput(
      `readScientificValue needs one stored component; this dataset has ${components.length}`,
    )
  }
  const plane = request.plane ?? defaultPlane(dataset)
  if (typeof plane !== 'object' || plane === null) {
    throw invalidInput('Scientific value plane must be an object')
  }
  const signal = combineAbortSignals(request.signal, plane.signal)
  const selection: ScientificPlaneReadRequest = {
    displayAxes: plane.displayAxes,
    fixedIndices: plane.fixedIndices,
    ...(plane.resolutionLevel === undefined ? {} : { resolutionLevel: plane.resolutionLevel }),
    ...(signal === undefined ? {} : { signal }),
  }
  const full = normalizeScientificPlaneReadRequest(dataset.descriptor, selection)
  if (x >= full.width || y >= full.height) {
    throw invalidInput(
      `Scientific value position (${x}, ${y}) is outside the ${full.width} × ${full.height} plane`,
    )
  }
  const read = normalizeScientificPlaneReadRequest(dataset.descriptor, {
    ...selection,
    x,
    y,
    width: 1,
    height: 1,
  })
  throwIfAborted(signal)
  let value: number | undefined
  for await (const block of dataset.readPlane(read)) {
    const type = block.format.sampleType
    const tile = rasterBlockToNumericTile(block, {
      ...(type === 'uint64' || type === 'int64' ? { targetSampleType: 'float64' } : {}),
      ...(signal === undefined ? {} : { signal }),
    })
    try {
      const sample = tile.data[numericTileSampleOffset(tile, 0, 0, 0)]
      if (
        value !== undefined ||
        tile.componentCount !== 1 ||
        tile.x !== x ||
        tile.y !== y ||
        tile.width !== 1 ||
        tile.height !== 1 ||
        typeof sample !== 'number'
      ) {
        throw invalidInput('Scientific dataset returned an unexpected block for one sample')
      }
      value = sample
    } finally {
      tile.release()
    }
  }
  if (value === undefined)
    throw invalidInput(`Scientific dataset returned no sample at (${x}, ${y})`)
  return value
}
