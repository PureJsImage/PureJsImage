import {
  parseBandFormula,
  type RasterBandMathExpression,
  type RasterBandMathFunction,
} from '../../analysis/raster-band-math.ts'
import { blankTile, is64Bit } from '../../engine/tile.ts'
import type { Area, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { sharedAll } from '../shared/align.ts'
import { digitsNote } from '../shared/measured.ts'
import { difference, type Markers, readWindow, scratch } from '../shared/window.ts'
import {
  type Component,
  type Context,
  colors,
  componentList,
  ownImage,
  type Step,
  stepKey,
  withoutObjects,
} from '../step.ts'

type Row = Float64Array
/** Fill `out` from the two rows. Rows of a file start at `atA` and `atB`. A step with one input ignores the second. */
type Loop = (out: Row, a: Row, atA: number, b: Row, atB: number, width: number) => void

const negate: Loop = (out, a, atA, _b, _atB, width) => {
  for (let i = 0; i < width; i++) out[i] = -(a[atA + i] ?? 0)
}
const add: Loop = (out, a, atA, b, atB, width) => {
  for (let i = 0; i < width; i++) out[i] = (a[atA + i] ?? 0) + (b[atB + i] ?? 0)
}
const subtract: Loop = (out, a, atA, b, atB, width) => {
  for (let i = 0; i < width; i++) out[i] = (a[atA + i] ?? 0) - (b[atB + i] ?? 0)
}
const multiply: Loop = (out, a, atA, b, atB, width) => {
  for (let i = 0; i < width; i++) out[i] = (a[atA + i] ?? 0) * (b[atB + i] ?? 0)
}
const divide: Loop = (out, a, atA, b, atB, width) => {
  for (let i = 0; i < width; i++) out[i] = (a[atA + i] ?? 0) / (b[atB + i] ?? 0)
}
const functions: Readonly<Record<RasterBandMathFunction, Loop>> = {
  abs(out, a, atA, _b, _atB, width) {
    for (let i = 0; i < width; i++) out[i] = Math.abs(a[atA + i] ?? 0)
  },
  sqrt(out, a, atA, _b, _atB, width) {
    for (let i = 0; i < width; i++) out[i] = Math.sqrt(a[atA + i] ?? 0)
  },
  log(out, a, atA, _b, _atB, width) {
    for (let i = 0; i < width; i++) out[i] = Math.log(a[atA + i] ?? 0)
  },
  exp(out, a, atA, _b, _atB, width) {
    for (let i = 0; i < width; i++) out[i] = Math.exp(a[atA + i] ?? 0)
  },
  min(out, a, atA, b, atB, width) {
    for (let i = 0; i < width; i++) out[i] = Math.min(a[atA + i] ?? 0, b[atB + i] ?? 0)
  },
  max(out, a, atA, b, atB, width) {
    for (let i = 0; i < width; i++) out[i] = Math.max(a[atA + i] ?? 0, b[atB + i] ?? 0)
  },
  pow(out, a, atA, b, atB, width) {
    for (let i = 0; i < width; i++) {
      const base = a[atA + i] ?? 0
      // `NaN ** 0` is 1, and a missing sample stays missing.
      out[i] = Number.isNaN(base) ? Number.NaN : base ** (b[atB + i] ?? 0)
    }
  },
}
const operators = { '+': add, '-': subtract, '*': multiply, '/': divide } as const

/** One row of numbers: of an image, or of a number or an earlier result. */
type Place = { readonly image: number } | { readonly row: number }
interface Operation {
  readonly loop: Loop
  readonly a: Place
  readonly b: Place
  readonly to: number
}
interface Formula {
  readonly operations: readonly Operation[]
  /** Rows that hold a number of the formula. They are filled once. */
  readonly numbers: ReadonlyMap<number, number>
  readonly rows: number
  readonly result: Place
}

/** Turn a formula into a list of loops over rows. No choice is left for each pixel. */
function compile(expression: RasterBandMathExpression): Formula {
  const operations: Operation[] = []
  const numbers = new Map<number, number>()
  const free: number[] = []
  let rows = 0
  const release = (place: Place) => {
    if ('row' in place && !numbers.has(place.row)) free.push(place.row)
  }
  const apply = (loop: Loop, first: RasterBandMathExpression, second = first): Place => {
    const a = visit(first)
    const b = second === first ? a : visit(second)
    // A row is read before it is written at the same place, so a result can replace an input.
    release(a)
    if (b !== a) release(b)
    const to = free.pop() ?? rows++
    operations.push({ loop, a, b, to })
    return { row: to }
  }
  function visit(node: RasterBandMathExpression): Place {
    switch (node.kind) {
      case 'literal': {
        const row = rows++
        numbers.set(row, node.value)
        return { row }
      }
      case 'input':
        return { image: node.inputIndex }
      case 'unary':
        return node.operator === '+' ? visit(node.operand) : apply(negate, node.operand)
      case 'binary':
        return apply(operators[node.operator], node.left, node.right)
      case 'call': {
        const [first, second] = node.arguments
        if (!first) throw invalidInput(`${node.function} needs a value`)
        return apply(functions[node.function], first, second)
      }
    }
  }
  const result = visit(expression)
  return { operations, numbers, rows, result }
}

const functionNames = Object.keys(functions)

/** Say which names a formula can use, and that every named image is used. */
function checkNames(formula: string, names: readonly string[]) {
  const used = new Set<string>()
  // The `e` of a number such as 1e3 is no name.
  for (const [, name = '', call] of formula.matchAll(
    /(?<![\w.])([A-Za-z_][A-Za-z0-9_]*)\s*(\()?/gu,
  )) {
    if (call) {
      if (!functionNames.includes(name))
        throw invalidInput(`There is no function "${name}". Use ${functionNames.join(', ')}.`)
    } else if (!names.includes(name))
      throw invalidInput(
        `The formula uses "${name}", which is not the name of an image. Names here: ${names.join(', ')}. Add others in "with".`,
      )
    else used.add(name)
  }
  const unused = names.find((name) => name !== 'image' && !used.has(name))
  if (unused) throw invalidInput(`The formula does not use "${unused}".`)
}

export function connect(whole: Step, values: OperationJsonObject, context: Context): Step {
  const { formula: text } = values
  if (typeof text !== 'string') throw invalidInput('Set "formula" to text.')
  const names = ['image', ...(context.others?.keys() ?? [])]
  const taken = names.find((name) => functionNames.includes(name))
  if (taken) throw invalidInput(`"${taken}" is a function. Give the image another name.`)
  checkNames(text, names)
  const ast = parseBandFormula(text, names)
  const { input, others } = sharedAll(context, whole)
  const steps = [input, ...others.values()]
  // One value per pixel is used for every color of the others.
  const widest = steps.reduce((most, step) =>
    colors(step).length > colors(most).length ? step : most,
  )
  const components = colors(widest)
  const mixed = steps.findIndex((step) => ![1, components.length].includes(colors(step).length))
  if (mixed >= 0)
    throw invalidInput(
      `The images have different numbers of values per pixel: "${names[mixed]}" has ${componentList(colors(steps[mixed] ?? input))}, and another one has ${componentList(components)}. Use one or the same number.`,
    )
  const { operations, numbers, rows, result } = compile(ast)
  const images = steps.map(({ image }) => image)
  // Only the images that the formula names are read.
  const places = [...operations.flatMap(({ a, b }) => [a, b]), result]
  const used = steps.map((_, i) => places.some((place) => 'image' in place && place.image === i))
  const missing = steps.map((step) =>
    components.map((_, c): { channel: number; missing: Markers } => {
      const channel = colors(step).length === 1 ? 0 : c
      return { channel, missing: step.components[channel]?.missing ?? [] }
    }),
  )
  const buffers = steps.map(() => scratch())
  const rowBuffer = scratch()
  const empty = new Float64Array(0)

  // Subtract original samples, even inside a longer expression such as abs(image - b).
  const direct = (place: Place) => 'image' in place || numbers.has(place.row)
  const rawDifference = ({ loop, a, b }: Operation) => loop === subtract && direct(a) && direct(b)
  const onlyDifference = operations.length === 1 && operations.every(rawDifference)

  /** One component of an area. */
  function run(tiles: readonly Tile[], area: Area, channel: number, output: Float64Array) {
    const { width, height } = area
    const windows = tiles.map((tile, i) => {
      const reading = missing[i]?.[channel]
      const buffer = buffers[i]
      return used[i] && reading && buffer
        ? readWindow(tile, area, reading, 0, 0, buffer).samples
        : empty
    })
    const work = rowBuffer(rows * width)
    const line = Array.from({ length: rows }, (_, i) => work.subarray(i * width, (i + 1) * width))
    for (const [row, value] of numbers) line[row]?.fill(value)
    const dataOf = (place: Place) =>
      ('image' in place ? windows[place.image] : line[place.row]) ?? empty
    const operand = (place: Place) => {
      if ('row' in place)
        return { data: line[place.row] ?? empty, stride: 0, channels: 1, start: 0 }
      const tile = tiles[place.image]
      if (!tile) throw invalidInput('The formula needs another image.')
      const { data, stride, channels } = tile
      const start =
        (area.y - tile.y) * stride +
        (area.x - tile.x) * channels +
        (missing[place.image]?.[channel]?.channel ?? 0)
      return { data, stride, channels, start }
    }
    const plan = operations.map((operation) => {
      const { loop, a, b, to } = operation
      const normal = {
        loop,
        out: line[to] ?? empty,
        a: dataOf(a),
        stepA: 'image' in a ? width : 0,
        b: dataOf(b),
        stepB: 'image' in b ? width : 0,
      }
      if (!context.precision || !rawDifference(operation)) return normal
      const left = operand(a),
        right = operand(b)
      if (!is64Bit(left.data) && !is64Bit(right.data)) return normal
      return {
        ...normal,
        loop: (out: Row, first: Row, i: number, second: Row, j: number, width: number) => {
          let l = left.start + (i / width) * left.stride
          let r = right.start + (j / width) * right.stride
          for (let x = 0; x < width; x++, l += left.channels, r += right.channels) {
            const u = first[i + x] ?? NaN,
              v = second[j + x] ?? NaN
            if (!Number.isFinite(u) || !Number.isFinite(v)) {
              out[x] = u - v
              continue
            }
            const p = left.data[l] ?? 0,
              q = right.data[r] ?? 0
            out[x] = difference(p, q, context.precision)
          }
        },
      }
    })
    const from = dataOf(result)
    const step = 'image' in result ? width : 0
    const count = components.length
    for (let y = 0; y < height; y++) {
      for (let i = 0; i < plan.length; i++) {
        const one = plan[i]
        if (one) one.loop(one.out, one.a, y * one.stepA, one.b, y * one.stepB, width)
      }
      const at = y * step
      for (let x = 0, to = y * width * count + channel; x < width; x++, to += count)
        output[to] = from[at + x] ?? 0
    }
  }

  const { image } = input
  const { width, height, place } = image
  const channels = components.length
  const color = widest.image.kind === 'color'
  const { ranges: _ranges, ...rest } = withoutObjects(input)
  return {
    ...rest,
    image: ownImage(context, {
      key: stepKey(whole, context, values),
      width,
      height,
      place,
      channels,
      type: 'float64',
      kind: color ? 'color' : 'values',
      keep: false,
      scratch: 8 * (used.filter(Boolean).length + 1),
      inputs: images,
      values: [],
      needs: (area) => area,
      compute(area, tiles) {
        const output = blankTile({ channels, type: 'float64' }, area)
        if (!(output.data instanceof Float64Array)) throw invalidInput('calculate gives float64')
        for (let c = 0; c < channels; c++) run(tiles, area, c, output.data)
        return output
      },
    }),
    components: components.map(
      ({ id, kind, name }): Component =>
        channels === 1 && !color
          ? { id: 'result', kind: 'intensity', name: 'Result', missing: [] }
          : { id, kind, missing: [], ...(name ? { name } : {}) },
    ),
    notes: [
      ...input.notes,
      ...images.flatMap((one) => digitsNote(one, context, !onlyDifference)).slice(0, 1),
    ],
  }
}
