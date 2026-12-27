import type { Area, EngineImage, Place } from '../engine/types.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import { arrayAxes, rowsByColumns, xyAxes } from '../inspect/describe-dataset.ts'
import type { Session } from '../inspect/inspect.ts'
import { selectedDataset, selectPlane } from '../inspect/selection.ts'
import type { RasterSampleType } from '../raster.ts'
import { rasterSampleBytes } from '../sample-bytes.ts'
import {
  type NormalizedScientificPlaneReadRequest,
  resolveScientificAxisAtResolutionLevel,
  resolveScientificPlaneComponents,
  type ScientificAxisDescriptor,
  type ScientificSpatialReference,
} from '../scientific/dataset.ts'
import { copyNativePlane } from '../scientific/native-plane.ts'
import { storesSouthFirst } from '../scientific/north-up.ts'
import { sampleDisplay } from '../scientific/sample-display.ts'
import { type SampleNoData, sampleNoData } from '../scientific/scalar-no-data.ts'
import { hasAssociatedAlpha, straighten } from '../scientific/straight-alpha.ts'
import type { Budget, pieceReader } from './pieces.ts'
import { pixelPlace } from './shared/place.ts'
import type { Markers } from './shared/window.ts'
import {
  engineType,
  nativeTile,
  type PlaneSelection,
  planeAdvice,
  queue,
  type Source,
  type SourceSettings,
  sourceStep,
  whiteIsZero,
} from './source.ts'
import {
  type Component,
  cutAxis,
  type Layout,
  type MapPlace,
  type OtherAxis,
  type Range,
  type Step,
} from './step.ts'

const mib = 2 ** 20
type Plane = NormalizedScientificPlaneReadRequest

/** 7981 / 3991 is meant to be 2, because the lengths of levels are rounded. */
function meant(full: number, level: number) {
  const near = Math.round(full / level)
  return Math.abs(full - near * level) < near ? near : full / level
}

type Axes = Layout['axes']

/** The coordinate system of a file that lies on a map. */
function mapOf(reference: ScientificSpatialReference | undefined): MapPlace | undefined {
  if (!reference) return
  const { crs, pixelToModel: map, metadata } = reference
  const { authority, code, kind, name } = crs
  if (kind === 'unknown' && !authority && !name && !map) return
  const wkt = metadata?.wkt
  return {
    ...(authority?.toUpperCase() === 'EPSG' && Number(code) > 0 ? { epsg: Number(code) } : {}),
    ...(typeof wkt === 'string' ? { wkt } : {}),
    straight: map !== undefined && map[1] === 0 && map[3] === 0,
  }
}

/**
 * The grid of a map. A turned map counts along its own rows and columns, in pixels that are
 * `scaleX` and `scaleY` times smaller than those of `reference`.
 */
function mapPlace(
  reference: ScientificSpatialReference | undefined,
  scaleX: number,
  scaleY: number,
): Place | undefined {
  const { crs, pixelToModel, pixelInterpretation } = reference ?? {}
  if (!crs || !pixelToModel) return
  const [a, b, c, d, e, f] = pixelToModel
  // Whole numbers are the corners of pixels, or their centers when the samples are points.
  const half = pixelInterpretation === 'pixel-is-point' ? 0.5 : 0
  const space = `${crs.authority ?? crs.kind} ${crs.code ?? crs.name ?? ''}`.trim()
  if (b === 0 && d === 0) return { space, x: c - half * a, y: f - half * e, stepX: a, stepY: e }
  const size = a * e - b * d
  if (!size) return
  // Every level has the same directions, apart from the last digits.
  const along = [a / scaleX, b / scaleY, d / scaleX, e / scaleY].map((value) =>
    Number(value.toPrecision(12)),
  )
  return {
    space: `${space} along ${along.join(', ')}`,
    x: ((c * e - f * b) / size - half) * scaleX,
    y: ((f * a - c * d) / size - half) * scaleY,
    stepX: scaleX,
    stepY: scaleY,
  }
}

/**
 * Axes that count to the east and to the north lie on a map, also when the file names no coordinate
 * system. The grid is missing when the coordinates are not evenly spaced.
 */
function compass([across, down]: Axes):
  | { readonly map: MapPlace; readonly place?: Place }
  | undefined {
  if (across.direction !== 'east' || down.direction !== 'north') return
  const { coordinates: x, unit = '' } = across
  const { coordinates: y, unit: other = '' } = down
  const degrees = [unit, other].every((name) => /^deg/iu.test(name))
  if (x.type !== 'linear' || y.type !== 'linear' || (unit !== other && !degrees))
    return { map: { straight: false } }
  return {
    map: { straight: true },
    place: {
      space: degrees ? 'geographic' : `projected in ${unit || 'an unknown unit'}`,
      x: x.origin - x.step / 2,
      y: y.origin - y.step / 2,
      stepX: x.step,
      stepY: y.step,
    },
  }
}

const placeOfAxes = (axes: Axes) => compass(axes)?.place ?? axisPlace(axes)

/** The grid that both axes measure in one unit. */
function axisPlace([across, down]: Axes): Place | undefined {
  const { coordinates: x, unit } = across
  const { coordinates: y } = down
  // An angle counts from the reference pixel of this image, so it places no other image.
  if (
    !unit ||
    unit !== down.unit ||
    /^(?:px|pixels?|deg(?:rees?)?|arc(?:min|sec)|rad)$/iu.test(unit)
  )
    return
  if (x.type !== 'linear' || y.type !== 'linear') return
  return {
    space: unit,
    x: x.origin - x.step / 2,
    y: y.origin - y.step / 2,
    stepX: x.step,
    stepY: y.step,
  }
}

/** The single values that mark a missing sample. */
function markersOf(type: RasterSampleType, missing: SampleNoData | undefined): Markers {
  const { exactSample, exactSpatial, sample, spatial, others = [] } = missing ?? {}
  const wide = type === 'int64' || type === 'uint64'
  const found = wide ? [exactSample, exactSpatial, ...others] : [sample, spatial, ...others]
  return [
    ...new Set(
      found.filter(
        (marker): marker is number | bigint =>
          typeof marker === (wide ? 'bigint' : 'number') && !Number.isNaN(marker),
      ),
    ),
  ]
}

/** Limits are all that is left of the rules besides single values. */
function hasRange({
  sample: _s,
  spatial: _p,
  others: _o,
  exactSample: _e,
  exactSpatial: _x,
  nan: _n,
  ...limits
}: SampleNoData) {
  return Object.values(limits).some((limit) => limit !== undefined && !Number.isNaN(limit))
}

/** Read the samples of a scientific file. */
export async function nativeSource(
  session: Session,
  select: PlaneSelection,
  { file, keyOf, count, inside }: SourceSettings,
  all: readonly string[],
): Promise<Source> {
  const dataset = await selectedDataset(session, select)
  const { region: _region, kind, stored: numbers, ...choice } = select
  const { descriptor, storage } = dataset
  const array = await arrayAxes(descriptor, choice)
  const shown = choice.axes ?? array
  const { request, selection } = selectPlane(session, dataset, {
    ...choice,
    ...(shown ? { axes: shown } : {}),
  })
  const { displayAxes, resolutionLevel } = request
  const [horizontal, vertical] = displayAxes
  const axis = (id: string, level = resolutionLevel) =>
    resolveScientificAxisAtResolutionLevel(descriptor, id, level)
  const axes: Axes = [axis(horizontal), axis(vertical)]
  const [{ length: width }, { length: height }] = axes
  const colors = all.length > 0 && kind === 'color'
  if (colors && all.length > 1)
    throw invalidInput(`Colors lie along one axis. Set only one of ${all.join(' and ')} to "all".`)
  const fullWidth = axis(horizontal, 0).length
  const fullHeight = axis(vertical, 0).length
  const { sampleType: type } = descriptor
  const missing = descriptor.components.map((_, i) => sampleNoData(descriptor, i, resolutionLevel))
  const componentsAt = (fixed: Plane['fixedIndices']): readonly Component[] =>
    resolveScientificPlaneComponents(descriptor, fixed).map(
      ({ id, kind, name, unit, conversion, whiteIsZero }, i) => {
        const { scale = 1, offset = 0, unit: valueUnit } = conversion ?? {}
        const plain = scale === 1 && offset === 0
        const named = unit ?? (plain ? valueUnit : undefined)
        return {
          id,
          kind,
          missing: markersOf(type, missing[i]),
          ...(name ? { name } : {}),
          ...(named ? { unit: named } : {}),
          ...(conversion && !plain ? { conversion } : {}),
          ...(whiteIsZero ? { whiteIsZero } : {}),
        }
      },
    )
  // A slice can have a rule of its own. All planes then have the same type.
  const rules = descriptor.axes.map(({ id, entries = [] }) => ({
    id,
    found: entries.flatMap(({ conversion }) => conversion ?? []),
  }))
  const every = [
    ...descriptor.components.flatMap(({ conversion }) => conversion ?? []),
    ...rules.flatMap(({ found }) => found),
  ]
  // A mask and numbered objects are numbers, whatever the file says about them.
  const drawn = kind === 'mask' || kind === 'labels'
  const scaled = !drawn && every.some(({ scale, offset }) => scale !== 1 || offset !== 0)
  const crossed = displayAxes.findIndex((id) =>
    rules.some((rule) => rule.id === id && rule.found[0]),
  )
  if (scaled && !numbers && crossed >= 0)
    throw unsupportedOperation(
      `Each position along "${selection.axes[crossed]}" has a scale and an offset of its own, so a picture along this axis cannot show values. Set "stored" to true for the numbers, or choose two other axes.`,
    )
  const ranged = missing.some(hasRange)
  const tables = descriptor.components.some(({ valueTable }) => valueTable)
  const display = sampleDisplay.get(descriptor)
  const { ranges: colorRanges, note } = display ?? {}
  const table = numbers || all.length ? undefined : display?.colorTable
  const palette = kind === 'color' ? table?.samples(engineType(type)) : undefined
  const rule = scaled || ranged || tables ? await import('./described.ts') : undefined
  const valuesFor = (components: readonly Component[]) =>
    palette
      ? palette
      : scaled && !numbers
        ? rule?.valuesOf(engineType(type), components, missing, { ranged, every })
        : ranged
          ? rule?.numbersOf(engineType(type), components, missing)
          : undefined
  const factorX = meant(fullWidth, width)
  const factorY = meant(fullHeight, height)
  // A map transform describes the plane of its own two axes only.
  const usual = xyAxes(descriptor)
  const mapped = displayAxes.every((id) => usual?.includes(id))
  const states = descriptor.levels.find(({ level }) => level === resolutionLevel)
  const map =
    (mapped ? mapOf(states?.spatialReference ?? descriptor.spatialReference) : undefined) ??
    compass(axes)?.map
  const southFirst = storesSouthFirst(descriptor, displayAxes, resolutionLevel)
  const placeAt = (level: number, scaleX = 1, scaleY = 1) => {
    const own = descriptor.levels.find((item) => item.level === level)?.spatialReference
    const map = own ? mapPlace(own, scaleX, scaleY) : mapPlace(descriptor.spatialReference, 1, 1)
    return (
      (mapped ? map : undefined) ?? placeOfAxes([axis(horizontal, level), axis(vertical, level)])
    )
  }
  // A smaller copy covers the same ground. So 7881 pixels in 247 are 31.907 each, and not 32.
  const [scaleX, scaleY] = [fullWidth / width, fullHeight / height]
  const full = placeAt(0) ?? pixelPlace(file, fullWidth, fullHeight)
  const stated = displayAxes.every((id) =>
    states?.axisCoordinates?.some(({ axisId }) => axisId === id),
  )
  const own =
    stated || states?.spatialReference ? placeAt(resolutionLevel, scaleX, scaleY) : undefined
  const place = own ?? { ...full, stepX: full.stepX * scaleX, stepY: full.stepY * scaleY }
  // In WGS 84 UTM and Web Mercator the grid gives metres at pixel corners.
  const code = map?.epsg ?? 0
  const metres =
    map?.straight &&
    (code === 3857 || (code >= 32601 && code <= 32660) || (code >= 32701 && code <= 32760))
  const projected = (
    axis: ScientificAxisDescriptor,
    edge: number,
    step: number,
  ): ScientificAxisDescriptor => ({
    ...axis,
    unit: 'm',
    coordinates: { type: 'linear', origin: edge + step / 2, step },
  })
  const grid: Axes = metres
    ? [projected(axes[0], place.x, place.stepX), projected(axes[1], place.y, place.stepY)]
    : axes
  const white = type === 'uint8' ? 255 : 65535
  const associated =
    !drawn &&
    !numbers &&
    hasAssociatedAlpha(descriptor.components) &&
    (type === 'uint8' ||
      type === 'uint16' ||
      type === 'float16' ||
      type === 'float32' ||
      type === 'float64')
  const bytesOfColor = type === 'uint8' || type === 'uint16'
  // A reader that does not say how the file is stored may decode a large part for every tile.
  const { maxWorkingBytes } = session.inspection.limits
  const pieceBytes = Math.min(64 * mib, Math.floor(maxWorkingBytes / 4 / count))
  let budget: Budget | undefined
  const alone = queue()

  /** The window of the file for a plane, in the numbers that are read. */
  function windowAt(fixedIndices: Plane['fixedIndices'], [component]: readonly Component[]) {
    const window = drawn || palette ? undefined : display?.window?.(fixedIndices)
    const { scale = 1, offset = 0 } = (numbers && component?.conversion) || {}
    if (!window || scale <= 0) return
    const [black, white] = window.range
    const range = [(black - offset) / scale, (white - offset) / scale] as const
    return { ...window, range }
  }

  /** One plane. A tile of it is read when the engine asks for it. */
  async function planeStep(fixedIndices: Plane['fixedIndices']) {
    const stored = await storage?.plane({ displayAxes, fixedIndices, resolutionLevel })
    const components = componentsAt(fixedIndices)
    const values = valuesFor(components)
    const plane = { ...request, fixedIndices, x: 0, y: 0, width, height }
    let pieces: ReturnType<typeof pieceReader> | undefined
    async function reader() {
      if (stored) return dataset
      if (!pieces) {
        const { Budget, pieceReader } = await import('./pieces.ts')
        // Give back the pieces of the plane before this one.
        budget?.release()
        budget ??= new Budget(pieceBytes)
        pieces = pieceReader(dataset, plane, session.meter, budget, pieceBytes)
      }
      return { descriptor, readPlane: pieces }
    }
    const read = async (
      area: Area,
      signal: AbortSignal | undefined,
      straight: boolean,
      precise: boolean,
    ) => {
      const { x, y, width, height } = area
      const bytes = new Uint8Array(width * height * components.length * rasterSampleBytes(type))
      const part = { ...plane, x, y, width, height, ...(signal ? { signal } : {}) }
      await copyNativePlane(await reader(), part, bytes, width)
      const tile = nativeTile(area, components.length, type, bytes)
      const { data } = tile
      if (
        straight &&
        (data instanceof Uint8Array ||
          data instanceof Uint16Array ||
          data instanceof Float32Array ||
          data instanceof Float64Array)
      )
        straighten(data, components.length)
      return values ? values.convert(tile, precise) : tile
    }
    const compute =
      (straight: boolean, precise = false): EngineImage['compute'] =>
      (area, _inputs, _values, signal) =>
        stored && !stored.forward
          ? read(area, signal, straight, precise)
          : alone(() => read(area, signal, straight, precise))
    const source = sourceStep(
      {
        key: keyOf(
          JSON.stringify([
            selection.page === undefined ? selection.dataset : `page-${selection.page}`,
            displayAxes,
            fixedIndices,
            resolutionLevel,
            ...(scaled && !numbers ? ['values'] : []),
            ...(palette ? ['colors'] : []),
          ]),
        ),
        width,
        height,
        type: values?.type ?? type,
        components: values?.components ?? components,
        place,
        inside,
        layout: {
          x: 0,
          y: 0,
          scaleX,
          scaleY,
          factorX,
          factorY,
          axes: grid,
        },
        ...(palette
          ? { ranges: palette.components.map((): Range => [0, 255]) }
          : ((components[0]?.kind === 'red' && (bytesOfColor || colorRanges)) || associated) &&
              !scaled
            ? {
                ranges: colorRanges ?? components.map((): Range => [0, bytesOfColor ? white : 1]),
              }
            : {}),
      },
      {
        ...stored,
        ...values?.image,
        compute: compute(false),
      },
      colors ? undefined : kind,
    )
    const window = windowAt(fixedIndices, components)
    const step: Step = {
      ...source,
      ...(window ? { window } : {}),
      // Pixels and exports keep the compact type. Measurements round only after the calculation.
      ...(scaled && !numbers && !palette && values?.type === 'float32'
        ? {
            image: {
              ...source.image,
              precise: {
                ...source.image,
                key: `${source.image.key} float64`,
                type: 'float64',
                compute: compute(false, true),
              },
            },
          }
        : {}),
      ...(associated
        ? {
            image: {
              ...source.image,
              key: `${source.image.key} straight`,
              associated: source.image,
              compute: compute(true),
            },
          }
        : {}),
      stored: palette ? palette.type : engineType(type),
      ...(table
        ? { meaning: table.meaning[palette ? 'colors' : 'numbers'] }
        : rule
          ? {
              meaning: rule.meaningOf({
                components,
                scaled,
                numbers: numbers === true,
                valid: descriptor.validRange,
                invalid: descriptor.noDataRange,
                tables,
                ...(values?.cover === undefined ? {} : { cover: values.cover }),
              }),
            }
          : {}),
      ...(map ? { map } : {}),
      ...(southFirst ? { southFirst } : {}),
    }
    return {
      step: descriptor.components[0]?.whiteIsZero ? whiteIsZero(step) : step,
      known: stored !== undefined,
    }
  }

  // A copy that is also smaller along another axis holds other planes.
  const levels = descriptor.levels
    .map(({ level }) => level)
    .filter((level) =>
      request.fixedIndices.every(
        ({ axisId }) => axis(axisId, level).length === axis(axisId).length,
      ),
    )
  const levelFor = (side: number) => {
    let best = resolutionLevel
    let size = Math.max(width, height)
    for (const level of levels) {
      const longer = Math.max(axis(horizontal, level).length, axis(vertical, level).length)
      if (longer >= size || longer < side) continue
      best = level
      size = longer
    }
    return best
  }

  let { step, known } = await planeStep(request.fixedIndices)
  let positions = [request.fixedIndices]
  if (session.opened.kind === 'native' && session.opened.sampleNote)
    step = { ...step, notes: [...step.notes, session.opened.sampleNote] }
  if (note) step = { ...step, notes: [...step.notes, note] }
  if (array && !choice.axes) step = { ...step, notes: [...step.notes, rowsByColumns(array)] }
  const keys = request.fixedIndices.map(({ axisId }, i) => selection.fixed[i]?.axis ?? axisId)
  for (const key of all)
    if (!keys.includes(key))
      throw invalidInput(
        `There is no axis "${key}" to read completely. Axes: ${keys.join(', ') || 'none besides the two of the image'}.`,
      )
  const others = request.fixedIndices.map(({ axisId, index }, i): OtherAxis => {
    const key = keys[i] ?? axisId
    const whole = axis(axisId)
    if (all.includes(key)) return { key, axis: whole }
    const open = whole.length > 1 && selection.defaults.includes(key)
    return {
      key,
      axis: cutAxis(whole, index, 1),
      ...(open ? { unchosen: whole.length } : {}),
    }
  })
  // The planes of a color image are its components.
  const kept = colors ? others.filter(({ key }) => !all.includes(key)) : others
  if (kept.length) step = { ...step, others: kept }
  const open = others.filter(({ unchosen }) => unchosen)
  if (open.length) step = { ...step, advice: [planeAdvice(open)] }
  if (all.length) {
    const inFile = (id: string) => descriptor.axes.findIndex((item) => item.id === id)
    const axes = others
      .map(({ key, axis }, i) => ({ key, axis, i }))
      .filter(({ key }) => all.includes(key))
      .sort(
        (a, b) => planeOrder(a.axis) - planeOrder(b.axis) || inFile(a.axis.id) - inFile(b.axis.id),
      )
    for (const { axis, i } of axes)
      positions = positions.flatMap((fixed) =>
        Array.from({ length: axis.length }, (_, index) =>
          fixed.map((item, at) => (at === i ? { ...item, index } : item)),
        ),
      )
    const steps: Step[] = []
    for (const fixed of positions) {
      const made = await planeStep(fixed)
      steps.push({ ...made.step, ...(kept.length ? { others: kept } : {}) })
      known &&= made.known
    }
    step = colors
      ? (await import('./color-planes.ts')).colorOfPlanes(steps, all.join(), inside)
      : { ...step, planes: { axes: axes.map(({ key }) => key), steps } }
    if (steps.some(({ meaning }) => meaning !== step.meaning))
      step = { ...step, meaning: `${step.meaning} Other planes have a rule of their own.` }
  }
  const { onceRead } = display ?? {}
  if (onceRead) step = { ...step, onceRead: positions.map((fixed) => () => onceRead(fixed)) }
  return {
    step: () => step,
    levelFor,
    turned: false,
    readerBytes: known ? 0 : pieceBytes,
    ...(known && storage ? { counts: storage.counts } : {}),
    async close() {},
  }
}

/** Planes follow each other as in most files: time changes last, and depth first. */
const planeOrder = ({ kind }: ScientificAxisDescriptor) =>
  kind === 'time' ? 0 : kind === 'channel' || kind === 'spectral' ? 2 : kind === 'space' ? 3 : 1
