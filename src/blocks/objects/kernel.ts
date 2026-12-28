import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { drawn, needKind, objectsOf } from '../shared/drawn.ts'
import { Runs } from '../shared/runs.ts'
import {
  type Context,
  derived,
  given,
  type Layout,
  pixelArea,
  type Step,
  sourceArea,
  sourcePoint,
  stepKey,
} from '../step.ts'
import { Table, type TableColumn } from '../table.ts'

/** Sums over the pixels of each object. Positions count from its first pixel, so they stay exact. */
export function moments({ height, first, from, to, object, count }: Runs) {
  const column = () => new Float64Array(count)
  const startX = column()
  const startY = column()
  const left = column()
  const right = column()
  const bottom = column()
  const pixels = column()
  const x = column()
  const y = column()
  const xx = column()
  const yy = column()
  const xy = column()
  for (let row = 0; row < height; row++)
    for (let run = first[row] ?? 0; run < (first[row + 1] ?? 0); run++) {
      const i = (object[run] ?? 0) - 1
      const a = from[run] ?? 0
      const b = to[run] ?? 0
      const known = pixels[i] ?? 0
      if (!known) {
        startX[i] = a
        startY[i] = row
        left[i] = a
        right[i] = b
      }
      left[i] = Math.min(left[i] ?? 0, a)
      right[i] = Math.max(right[i] ?? 0, b)
      bottom[i] = row + 1
      const n = b - a
      const over = a - (startX[i] ?? 0)
      const down = row - (startY[i] ?? 0)
      const sum = n * over + (n * (n - 1)) / 2
      pixels[i] = known + n
      x[i] = (x[i] ?? 0) + sum
      y[i] = (y[i] ?? 0) + n * down
      xx[i] = (xx[i] ?? 0) + over * (2 * sum - n * over) + ((n - 1) * n * (2 * n - 1)) / 6
      yy[i] = (yy[i] ?? 0) + n * down * down
      xy[i] = (xy[i] ?? 0) + sum * down
    }
  return { startX, startY, left, right, bottom, pixels, x, y, xx, yy, xy }
}

/** The ellipse with the same second moments. */
function ellipse(xx: number, yy: number, xy: number) {
  const radius = Math.sqrt((xx - yy) ** 2 + 4 * xy * xy)
  const major = 4 * Math.sqrt(Math.max(0, (xx + yy + radius) / 2))
  const minor = 4 * Math.sqrt(Math.max(0, (xx + yy - radius) / 2))
  const aspect = minor === 0 ? Number.NaN : major / minor
  // JavaScript engines may differ in the last digit of atan2. Rounded, tables are the same everywhere.
  const angle = Math.round(0.5e12 * Math.atan2(2 * xy, xx - yy)) / 1e12
  return [major, minor, aspect, angle] as const
}

/** The unit and the pixel size, when both axes have the same. */
export function physicalPixel([across, down]: Layout['axes']) {
  if (across.coordinates.type !== 'linear' || down.coordinates.type !== 'linear') return
  const { unit } = across
  if (unit === undefined || unit !== down.unit) return
  return { unit, x: across.coordinates, y: down.coordinates }
}

/** Memory for the sums and the columns. Nobody knows the number of objects before they are found. */
const tableBytes = ({ count }: Runs, { axes }: Layout) =>
  8 * count * (physicalPixel(axes) ? 32 : 24)

/** One row for each object. Positions and areas count full-resolution pixels of the source. */
export function objectTable(runs: Runs, layout: Layout): Table {
  const { count, numbers } = runs
  const sums = moments(runs)
  const { scaleX, scaleY, axes, swapped } = layout
  const covered = pixelArea(layout)
  const physical = physicalPixel(axes)
  const columns: TableColumn[] = []
  const add = (name: string, unit?: string) => {
    const values = new Float64Array(count)
    columns.push({ name, values, ...(unit ? { unit } : {}) })
    return values
  }
  const label = new Float64Array(count)
  columns.push({
    name: 'label',
    values: label,
    ...(numbers && !(numbers instanceof Uint32Array) ? { integers: numbers } : {}),
  })
  const x = add('x', 'pixel')
  const y = add('y', 'pixel')
  const width = add('width', 'pixel')
  const height = add('height', 'pixel')
  const centroidX = add('centroidX', 'pixel')
  const centroidY = add('centroidY', 'pixel')
  const area = add('area', 'pixel²')
  const shapes = (prefix: string, unit: string) => {
    const name = (text: string) => (prefix ? prefix + text[0]?.toUpperCase() + text.slice(1) : text)
    return [
      add(name('equivalentCircularDiameter'), unit),
      add(name('majorAxisLength'), unit),
      add(name('minorAxisLength'), unit),
      add(name('aspectRatio')),
      add(name('orientationRadians'), 'rad'),
    ]
  }
  const shape = shapes('', 'pixel')
  const measured = physical && {
    ...physical,
    area: add('physicalArea', `${physical.unit}²`),
    centroidX: add('physicalCentroidX', physical.unit),
    centroidY: add('physicalCentroidY', physical.unit),
    shape: shapes('physical', physical.unit),
  }
  for (let i = 0; i < count; i++) {
    const n = sums.pixels[i] ?? 0
    const left = sums.left[i] ?? 0
    const top = sums.startY[i] ?? 0
    const box = sourceArea(layout, {
      x: left,
      y: top,
      width: (sums.right[i] ?? 0) - left,
      height: (sums.bottom[i] ?? 0) - top,
    })
    label[i] = Number(numbers?.[i] ?? i + 1)
    x[i] = box.x
    y[i] = box.y
    width[i] = box.width
    height[i] = box.height
    const sumX = sums.x[i] ?? 0
    const sumY = sums.y[i] ?? 0
    const meanX = (sums.startX[i] ?? 0) + sumX / n
    const meanY = top + sumY / n
    const [middleX, middleY] = sourcePoint(layout, meanX + 0.5, meanY + 0.5)
    centroidX[i] = middleX
    centroidY[i] = middleY
    // Whole numbers, so nothing is lost before the division.
    const xx = (n * (sums.xx[i] ?? 0) - sumX * sumX) / (n * n)
    const yy = (n * (sums.yy[i] ?? 0) - sumY * sumY) / (n * n)
    const xy = (n * (sums.xy[i] ?? 0) - sumX * sumY) / (n * n)
    const write = (
      to: readonly Float64Array[],
      pixelArea: number,
      stepX: number,
      stepY: number,
    ) => {
      const [a, b] = [xx * stepX * stepX, yy * stepY * stepY]
      const found = ellipse(swapped ? b : a, swapped ? a : b, xy * stepX * stepY)
      ;[2 * Math.sqrt(pixelArea / Math.PI), ...found].forEach((value, c) => {
        const column = to[c]
        if (column) column[i] = value
      })
    }
    area[i] = n * covered
    write(shape, n * covered, scaleX, scaleY)
    if (!measured) continue
    const size = n * Math.abs(measured.x.step * measured.y.step)
    measured.area[i] = size
    const across = measured.x.origin + meanX * measured.x.step
    const down = measured.y.origin + meanY * measured.y.step
    measured.centroidX[i] = swapped ? down : across
    measured.centroidY[i] = swapped ? across : down
    write(measured.shape, size, measured.x.step, measured.y.step)
  }
  const [across, down] = swapped ? [axes[1], axes[0]] : axes
  return new Table(count, columns, [across.id, down.id])
}

export async function connect(
  whole: Step,
  values: OperationJsonObject,
  context: Context,
): Promise<Step> {
  const other = context.others?.get('measure')
  const [input, bright] = other
    ? (await import('../shared/align.ts')).shared(context, whole, other, 'measure')
    : [whole]
  const { image, layout } = input
  needKind(context, image, ['mask', 'labels'])
  const key = stepKey(whole, context, values)
  const corners = values.connectivity === 8
  const runs = objectsOf(context, input, corners)
  const shapes = derived(context, `${key}:table`, [runs], ([made], grow) => {
    const found = given(made, Runs)
    grow(tableBytes(found, layout))
    return objectTable(found, layout)
  })
  const {
    table,
    found,
    advice = [],
  } = bright
    ? (await import('./measure.ts')).measure(context, key, runs, shapes, bright)
    : { table: shapes, found: undefined }
  const result = {
    ...{ runs, table, measured: table },
    ...(found ? { found } : {}),
    ...(advice.length ? { advice: [...(input.advice ?? []), ...advice] } : {}),
  }
  // The numbers that a file stores are the numbers in the table.
  if (image.kind === 'labels') return { ...input, ...result }
  // Objects of a mask never touch when corners join, so their edges are the edges of the mask.
  const objects = corners ? { objects: input } : {}
  return { ...drawn(context, input, key, runs, 'labels'), ...result, ...objects }
}
