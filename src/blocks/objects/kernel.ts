import type { EngineImage } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { shared } from '../shared/align.ts'
import { collectRuns, drawRuns, Runs, runBytes } from '../shared/runs.ts'
import {
  type Context,
  derived,
  given,
  kindNames,
  type Layout,
  oneComponent,
  ownImage,
  ownValue,
  type Step,
  sourceArea,
  stepKey,
} from '../step.ts'
import { Table, type TableColumn } from '../table.ts'
import { measure } from './measure.ts'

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
  return [major, minor, aspect, 0.5 * Math.atan2(2 * xy, xx - yy)] as const
}

/** The unit and the pixel size, when both axes have the same. */
export function physicalPixel([across, down]: Layout['axes']) {
  if (across.coordinates.type !== 'linear' || down.coordinates.type !== 'linear') return
  const { unit } = across
  if (unit === undefined || unit !== down.unit) return
  return { unit, x: across.coordinates, y: down.coordinates }
}

/** One row for each object. Positions and areas count full-resolution pixels of the source. */
export function objectTable(runs: Runs, layout: Layout): Table {
  const { count, numbers } = runs
  const sums = moments(runs)
  const { scaleX, scaleY, axes } = layout
  const physical = physicalPixel(axes)
  const columns: TableColumn[] = []
  const add = (name: string, unit?: string) => {
    const values = new Float64Array(count)
    columns.push({ name, values, ...(unit ? { unit } : {}) })
    return values
  }
  const label = add('label')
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
    label[i] = numbers?.[i] ?? i + 1
    x[i] = box.x
    y[i] = box.y
    width[i] = box.width
    height[i] = box.height
    const sumX = sums.x[i] ?? 0
    const sumY = sums.y[i] ?? 0
    const meanX = (sums.startX[i] ?? 0) + sumX / n
    const meanY = top + sumY / n
    centroidX[i] = (layout.x + meanX + 0.5) * scaleX
    centroidY[i] = (layout.y + meanY + 0.5) * scaleY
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
      const found = ellipse(xx * stepX * stepX, yy * stepY * stepY, xy * stepX * stepY)
      ;[2 * Math.sqrt(pixelArea / Math.PI), ...found].forEach((value, c) => {
        const column = to[c]
        if (column) column[i] = value
      })
    }
    area[i] = n * scaleX * scaleY
    write(shape, n * scaleX * scaleY, scaleX, scaleY)
    if (!measured) continue
    const size = n * Math.abs(measured.x.step * measured.y.step)
    measured.area[i] = size
    measured.centroidX[i] = measured.x.origin + meanX * measured.x.step
    measured.centroidY[i] = measured.y.origin + meanY * measured.y.step
    write(measured.shape, size, measured.x.step, measured.y.step)
  }
  return new Table(count, columns, [axes[0].id, axes[1].id])
}

/** Labels that are drawn from the objects. The pixels before this step are not read again. */
function labelImage(
  context: Context,
  from: EngineImage,
  key: string,
  runs: ReturnType<typeof found>,
) {
  const { width, height, place } = from
  return ownImage(context, {
    key,
    width,
    height,
    place,
    channels: 1,
    type: 'uint32',
    kind: 'labels',
    keep: false,
    inputs: [],
    values: [runs],
    needs: (area) => area,
    compute(area, _inputs, [value]) {
      const data = new Uint32Array(area.width * area.height)
      drawRuns(given(value, Runs), area, data)
      return { ...area, channels: 1, stride: area.width, data }
    },
  })
}

function found(context: Context, { image, components }: Step, key: string, corners: boolean) {
  const { width, height } = image
  const stored = image.kind === 'labels'
  return ownValue(context, {
    key: `${key}:runs`,
    needs: [],
    image,
    block: 256,
    bytes: runBytes(width, height),
    begin: (_needs, grow) => {
      const reading = { channel: 0, missing: components[0]?.missing ?? [] }
      return collectRuns(width, height, reading, { stored, corners }, grow)
    },
  })
}

export function connect(whole: Step, values: OperationJsonObject, context: Context): Step {
  const other = context.others?.get('measure')
  const [input, bright] = other ? shared(context, whole, other, 'measure') : [whole]
  const { image, layout } = input
  if (image.kind !== 'mask' && image.kind !== 'labels')
    throw invalidInput(
      `objects needs a mask or numbered objects, and this image holds ${kindNames[image.kind]}. Use threshold first.`,
    )
  const key = stepKey(whole, context, values)
  const corners = values.connectivity === 8
  const runs = found(context, input, key, corners)
  const shapes = derived(context, `${key}:table`, [runs], ([made]) =>
    objectTable(given(made, Runs), layout),
  )
  const { table, notes } = bright
    ? measure(context, key, runs, shapes, bright)
    : { table: shapes, notes: [] }
  const result = { table, notes: [...input.notes, ...notes] }
  // The numbers that a file stores are the numbers in the table.
  if (image.kind === 'labels') return { ...input, ...result }
  const component = { id: 'label', kind: 'scalar', missing: [] } as const
  const step = oneComponent(input, labelImage(context, image, key, runs), component)
  // Objects of a mask never touch when corners join, so their edges are the edges of the mask.
  return { ...step, ...result, ...(corners ? { objects: input } : {}) }
}
