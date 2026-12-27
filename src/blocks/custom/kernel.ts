import type { Area, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import type { Block } from '../definitions.ts'
import { type Markers, readWindow, scratch } from '../shared/window.ts'
import { around, type Connect, digitsNote, ownImage, stepKey, withoutObjects } from '../step.ts'

const checkGuard = 64

/**
 * Copy one component and its neighbours into a buffer that holds nothing else. A border of `guard`
 * samples lies around them, so reading there cannot reach another tile and cannot go unnoticed.
 */
function guarded(
  { samples, stride }: ReturnType<typeof readWindow>,
  guard: number,
  border: (index: number) => number,
) {
  const rows = samples.length / stride
  const wide = stride + 2 * guard
  const input = new Float64Array(wide * (rows + 2 * guard))
  for (let i = 0; i < input.length; i++) input[i] = border(i)
  for (let row = 0; row < rows; row++)
    input.set(samples.subarray(row * stride, (row + 1) * stride), (row + guard) * wide + guard)
  return { input, stride: wide }
}

/** Run a custom block on every component except alpha, which is copied. */
export function customConnect({ neighbours, apply }: Block, id: number): Connect {
  return (input, values, context) => {
    const { image, components, ranges: _ranges, ...rest } = withoutObjects(input)
    const { width, height, place, channels, kind } = image
    const checked = new Set<number>()
    const buffer = scratch()

    function calculate(
      tile: Tile,
      area: Area,
      channel: number,
      missing: Markers,
      values: OperationJsonObject,
    ) {
      const window = readWindow(tile, area, { channel, missing }, neighbours, neighbours, buffer)
      const run = (guard: number, border: (index: number) => number) => {
        const { input, stride } = guarded(window, guard, border)
        const output = new Float64Array(area.width * area.height)
        const edge = neighbours + guard
        apply(input, output, values, {
          ...{ width: area.width, height: area.height, x: area.x, y: area.y },
          ...{ stride, start: edge * stride + edge, neighbours, component: channel },
        })
        return output
      }
      const output = run(1, () => Number.NaN)
      if (checked.has(channel)) return output
      // Repeat the first tile with another border and row length. Only samples outside the promised
      // neighbours have moved, so any difference means that the loop read them.
      const again = run(checkGuard, (i) => (i % 2 ? 1e9 : -1e9))
      for (let i = 0; i < output.length; i++) {
        const a = output[i] ?? 0
        const b = again[i] ?? 0
        if (a !== b && !(Number.isNaN(a) && Number.isNaN(b)))
          throw invalidInput(
            `The loop reads more than neighbours: ${neighbours} samples away, or gives a different result each time. Raise "neighbours" to cover every sample it reads.`,
          )
      }
      checked.add(channel)
      return output
    }

    return {
      ...rest,
      notes: [...rest.notes, ...digitsNote(image, context)],
      // The loop can compute anything, so units and markers of the input no longer hold.
      components: components.map(({ id, kind, name }) => ({
        id,
        kind,
        ...(name ? { name } : {}),
        missing: [],
      })),
      image: ownImage(context, {
        // Two blocks can have the same name.
        key: `${stepKey(input, context, values)}#${id}`,
        width,
        height,
        place,
        channels,
        type: 'float64',
        kind: kind === 'color' ? kind : 'values',
        // It is not known how long the loop takes.
        keep: true,
        // The window, and the same with a border.
        scratch: 16,
        inputs: [image],
        values: [],
        needs: (area) => around(image, area, neighbours),
        compute(area, [tile]) {
          if (!tile) throw invalidInput('A custom block needs an image')
          const data = new Float64Array(area.width * area.height * channels)
          for (let channel = 0; channel < channels; channel++) {
            const { kind, missing = [] } = components[channel] ?? {}
            if (kind === 'alpha') {
              const from = (area.y - tile.y) * tile.stride + (area.x - tile.x) * channels + channel
              for (let y = 0, to = channel; y < area.height; y++)
                for (let x = 0; x < area.width; x++, to += channels)
                  data[to] = Number(tile.data[from + y * tile.stride + x * channels])
              continue
            }
            const output = calculate(tile, area, channel, missing, values)
            for (let i = 0; i < output.length; i++) data[i * channels + channel] = output[i] ?? 0
          }
          return { ...area, channels, stride: area.width * channels, data }
        },
      }),
    }
  }
}
