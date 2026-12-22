import type { Tile } from '../../engine/types.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { needKind } from '../shared/drawn.ts'
import { skippedNote } from '../shared/reach.ts'
import { type Reading, readWindow, scratch } from '../shared/window.ts'
import { type Context, oneComponent, pixelImage, type Step, stepKey } from '../step.ts'

const background = 0
const marked = 1
const absent = 2

/** How far a disc reaches to the side in each row, from its middle row outwards. */
export function disc(radiusX: number, radiusY: number) {
  return Uint8Array.from({ length: Math.floor(radiusY) + 1 }, (_, y) => {
    const share = radiusY ? y / radiusY : 0
    return Math.floor(radiusX * Math.sqrt(1 - share * share) + 1e-9)
  })
}

/**
 * Give every pixel this value when some pixel in the disc around it has the value. Missing samples
 * do not change. Two passes over the rows find the nearest one in each column, and two passes along
 * each row spread the width that the disc has at that distance.
 */
function spread(
  state: Uint8Array,
  wide: number,
  tall: number,
  half: Uint8Array,
  value: number,
  far: Uint8Array,
) {
  const limit = half.length
  const size = wide * tall
  for (let i = 0; i < size; i++) {
    const above = i < wide ? limit : (far[i - wide] ?? 0) + 1
    far[i] = state[i] === value ? 0 : above < limit ? above : limit
  }
  for (let i = size - wide - 1; i >= 0; i--) {
    const below = (far[i + wide] ?? 0) + 1
    if (below < (far[i] ?? 0)) far[i] = below
  }
  for (let start = 0; start < size; start += wide) {
    let reach = -1
    for (let x = 0; x < wide; x++) {
      const distance = far[start + x] ?? limit
      if (distance < limit) {
        const right = x + (half[distance] ?? 0)
        if (right > reach) reach = right
      }
      if (reach >= x && state[start + x] !== absent) state[start + x] = value
    }
    reach = wide
    for (let x = wide - 1; x >= 0; x--) {
      const distance = far[start + x] ?? limit
      if (distance < limit) {
        const left = x - (half[distance] ?? 0)
        if (left < reach) reach = left
      }
      if (reach <= x && state[start + x] !== absent) state[start + x] = value
    }
  }
}

function readState(
  tile: Tile,
  reading: Reading,
  state: Uint8Array,
  buffer: ReturnType<typeof scratch>,
) {
  const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i] ?? 0
    state[i] = Number.isNaN(sample) ? absent : sample ? marked : background
  }
}

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const { image, components, layout } = input
  needKind(context, image, ['mask'])
  const radius = Number(values.radius)
  const samples = (factor: number) =>
    factor > 1 ? (radius / factor < 0.5 ? 0 : Math.max(1, radius / factor)) : radius
  const radiusX = samples(layout.factorX)
  const radiusY = samples(layout.factorY)
  if (!radiusX && !radiusY)
    return { ...input, notes: [...input.notes, skippedNote(context, 'radius', radius)] }
  const half = disc(radiusX, radiusY)
  const { operation } = values
  // Growing spreads the marks, and shrinking spreads the background.
  const first = operation === 'dilate' || operation === 'close' ? marked : background
  const passes = operation === 'open' || operation === 'close' ? [first, 1 - first] : [first]
  const reading = { channel: 0, missing: components[0]?.missing ?? [] }
  const buffer = scratch()
  let state = new Uint8Array(0)
  let far = new Uint8Array(0)
  const made = pixelImage(
    context,
    image,
    {
      key: stepKey(input, context, values),
      type: 'uint8',
      kind: 'mask',
      keep: true,
      reach: [passes.length * (half[0] ?? 0), passes.length * (half.length - 1)],
      scratch: 10,
    },
    (tile, area, output) => {
      const { width: wide, height: tall } = tile
      if (state.length < wide * tall) {
        state = new Uint8Array(wide * tall)
        far = new Uint8Array(wide * tall)
      }
      readState(tile, reading, state, buffer)
      for (const value of passes) spread(state, wide, tall, half, value, far)
      for (let row = 0, i = 0; row < area.height; row++) {
        const start = (area.y - tile.y + row) * wide + area.x - tile.x
        for (let x = 0; x < area.width; x++, i++) output[i] = state[start + x] === marked ? 1 : 0
      }
    },
  )
  return oneComponent(input, made, { id: 'mask', kind: 'scalar', missing: [] }, [0, 1])
}
