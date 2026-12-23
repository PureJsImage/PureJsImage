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
export const scientificMapAxes = (
  descriptor: NormalizedScientificDatasetDescriptor,
): readonly [column: ScientificAxisDescriptor, row: ScientificAxisDescriptor] | undefined => {
  const space = descriptor.axes.filter(({ kind }) => kind === 'space')
  const named = (...names: readonly string[]) =>
    names.flatMap((name) => space.filter(({ id }) => id.toLowerCase() === name))[0]
  const towards = (direction: 'north' | 'east') => {
    const found = space.filter((axis) => axis.direction === direction)
    return found.length === 1 ? found[0] : undefined
  }
  const column = towards('east') ?? named('x', 'lon', 'longitude')
  const row = towards('north') ?? named('y', 'lat', 'latitude')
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

/** Bounds of a grid that starts at pixel coordinate `left`, `top`. */
export const affineBounds = (
  [a, b, c, d, e, f]: ScientificAffineTransform,
  width: number,
  height: number,
  left = 0,
  top = 0,
): ScientificSpatialBounds => {
  const corners = [
    [left, top],
    [left + width, top],
    [left, top + height],
    [left + width, top + height],
  ] as const
  const xs = corners.map(([x, y]) => a * x + b * y + c)
  const ys = corners.map(([x, y]) => d * x + e * y + f)
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  }
}

const closeBounds = (left: ScientificSpatialBounds, right: ScientificSpatialBounds): boolean =>
  (['minX', 'minY', 'maxX', 'maxY'] as const).every(
    (side) =>
      Math.abs(left[side] - right[side]) <=
      Math.max(1, Math.abs(left[side]), Math.abs(right[side])) * 1e-12,
  )

/**
 * Move the transform, its inverse and the bounds to a new grid. Sizes are columns then rows.
 * Without a transform the bounds go too, because alone they do not locate the new samples.
 */
export const regridSpatialReference = (
  reference: ScientificSpatialReference,
  [sourceWidth, sourceHeight]: readonly [number, number],
  [width, height]: readonly [number, number],
  x: AxisRegrid,
  y: AxisRegrid,
): ScientificSpatialReference => {
  const { pixelToModel, modelToPixel, bounds, ...rest } = reference
  if (pixelToModel === undefined) return rest
  // Integer coordinates are pixel edges on an area grid and sample centers on a point grid.
  // The center of `scale` samples is half of `scale - 1` past the first one.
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
  // Cells keep covering the same ground when their size changes, so their edge moves.
  const joined =
    point &&
    bounds !== undefined &&
    !closeBounds(bounds, affineBounds(pixelToModel, sourceWidth, sourceHeight))
  const edge = (scale: number) => (point && !joined ? (1 / scale - 1) / 2 : 0)
  const inset = joined ? 1 : 0
  return {
    ...rest,
    pixelToModel: transform,
    ...(inverse && { modelToPixel: inverse }),
    ...(bounds && {
      bounds: affineBounds(transform, width - inset, height - inset, edge(x.scale), edge(y.scale)),
    }),
  }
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
  const kept: ScientificSpatialReference = {
    ...identity,
    ...marker,
    ...(pixelToModel && { pixelToModel }),
    ...(modelToPixel && { modelToPixel }),
    ...(bounds && { bounds }),
  }
  if (
    column.length === axes[0].length &&
    row.length === axes[1].length &&
    [x, y].every(({ start, scale }) => start === 0 && scale === 1)
  )
    return kept
  return regridSpatialReference(
    kept,
    [axes[0].length, axes[1].length],
    [column.length, row.length],
    x,
    y,
  )
}
