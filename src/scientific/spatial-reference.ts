import type {
  NormalizedScientificDatasetDescriptor,
  ScientificAffineTransform,
  ScientificAxisDescriptor,
  ScientificSpatialBounds,
  ScientificSpatialReference,
} from './dataset.ts'

/**
 * The two axes that `pixelToModel` addresses, as column then row. Storage and display order do not
 * decide this: CF grids store latitude before longitude, and a plane may be displayed transposed.
 */
const scientificMapAxes = (
  descriptor: NormalizedScientificDatasetDescriptor,
): readonly [column: ScientificAxisDescriptor, row: ScientificAxisDescriptor] | undefined => {
  const space = descriptor.axes.filter(({ kind }) => kind === 'space')
  const named = (...names: readonly string[]) =>
    names.flatMap((name) => space.filter(({ id }) => id.toLowerCase() === name))[0]
  const column = named('x', 'lon', 'longitude')
  const row = named('y', 'lat', 'latitude')
  if (column && row) return [column, row]
  const { planeReads } = descriptor.capabilities
  const pair =
    planeReads.kind === 'ordered-axis-pairs' && planeReads.pairs.length === 1
      ? planeReads.pairs[0]?.map((id) => space.find((axis) => axis.id === id))
      : undefined
  if (pair?.[0] && pair[1]) return [pair[0], pair[1]]
  return space.length === 2 && space[0] && space[1] ? [space[0], space[1]] : undefined
}

/** Output sample `i` covers the source samples from `start + i * scale` to one `scale` later. */
export interface AxisRegrid {
  readonly start: number
  readonly scale: number
}

const sameGrid: AxisRegrid = Object.freeze({ start: 0, scale: 1 })

const affineBounds = (
  [a, b, c, d, e, f]: ScientificAffineTransform,
  width: number,
  height: number,
): ScientificSpatialBounds => {
  const xs = [c, a * width + c, b * height + c, a * width + b * height + c]
  const ys = [f, d * width + f, e * height + f, d * width + e * height + f]
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  }
}

const closeBounds = (left: ScientificSpatialBounds, right: ScientificSpatialBounds): boolean => {
  const close = (a: number, b: number) =>
    Math.abs(a - b) <= Math.max(1, Math.abs(a), Math.abs(b)) * 1e-12
  return (
    close(left.minX, right.minX) &&
    close(left.minY, right.minY) &&
    close(left.maxX, right.maxX) &&
    close(left.maxY, right.maxY)
  )
}

/**
 * The one rule for map coordinates of a derived level-zero dataset.
 *
 * - The transform, its inverse and the bounds stay while both map axes are still output axes, in
 *   any order. They follow the samples when an axis is cropped or scaled.
 * - They go when a slice or projection removes a map axis, or when the map axes are unknown.
 * - The no-data marker stays only when `keepNoData` says the output still stores source values.
 * - Without a transform or a marker nothing is left to say, so there is no reference.
 *
 * Metadata inside the reference stays as evidence about the original file.
 */
export const derivedSpatialReference = (
  source: NormalizedScientificDatasetDescriptor,
  outputAxes: readonly ScientificAxisDescriptor[],
  options: Readonly<{
    keepNoData: boolean
    regrid?: ReadonlyMap<string, AxisRegrid>
  }>,
): ScientificSpatialReference | undefined => {
  const reference = source.levels[0]?.spatialReference ?? source.spatialReference
  if (reference === undefined) return undefined
  const { noData, pixelToModel, modelToPixel, bounds, ...identity } = reference
  const marker = options.keepNoData && noData !== undefined ? { noData } : undefined
  const axes = scientificMapAxes(source)
  const column = outputAxes.find(({ id }) => id === axes?.[0].id)
  const row = outputAxes.find(({ id }) => id === axes?.[1].id)
  if (axes === undefined || column === undefined || row === undefined)
    return marker && { ...identity, ...marker }

  const x = options.regrid?.get(column.id) ?? sameGrid
  const y = options.regrid?.get(row.id) ?? sameGrid
  if (
    column.length === axes[0].length &&
    row.length === axes[1].length &&
    [x, y].every(({ start, scale }) => start === 0 && scale === 1)
  )
    return {
      ...identity,
      ...(pixelToModel && { pixelToModel }),
      ...(modelToPixel && { modelToPixel }),
      ...(bounds && { bounds }),
      ...marker,
    }
  // Bounds alone do not locate the samples of a new grid.
  if (pixelToModel === undefined) return { ...identity, ...marker }

  // Integer coordinates are pixel edges on an area grid and sample centers on a point grid.
  const point = reference.pixelInterpretation === 'pixel-is-point'
  const dx = x.start + (point ? (x.scale - 1) / 2 : 0)
  const dy = y.start + (point ? (y.scale - 1) / 2 : 0)
  const [a, b, c, d, e, f] = pixelToModel
  const transform: ScientificAffineTransform = [
    a * x.scale,
    b * y.scale,
    c + a * dx + b * dy,
    d * x.scale,
    e * y.scale,
    f + d * dx + e * dy,
  ]
  const inverse: ScientificAffineTransform | undefined = modelToPixel && [
    modelToPixel[0] / x.scale,
    modelToPixel[1] / x.scale,
    (modelToPixel[2] - dx) / x.scale,
    modelToPixel[3] / y.scale,
    modelToPixel[4] / y.scale,
    (modelToPixel[5] - dy) / y.scale,
  ]
  // Point bounds may join the outer samples or include their cells. Keep the source's choice.
  const inset =
    point &&
    bounds !== undefined &&
    !closeBounds(bounds, affineBounds(pixelToModel, axes[0].length, axes[1].length))
      ? 1
      : 0
  return {
    ...identity,
    pixelToModel: transform,
    ...(inverse && { modelToPixel: inverse }),
    ...(bounds && { bounds: affineBounds(transform, column.length - inset, row.length - inset) }),
    ...marker,
  }
}
