import type { EngineValue } from '../../engine/types.ts'
import { type Context, given, ownValue, type Step } from '../step.ts'
import { Finding, partOf, type Reads } from './findings.ts'
import { readWindow, scratch } from './window.ts'
import { percent, short } from './words.ts'

/** Which values are drawn as black and white, and how many of those that a result reads lie outside. */
export const clippedShare =
  (context: Context, name: string, step: Step, range: EngineValue<Float64Array>) =>
  (reads: Reads): EngineValue<Finding> | undefined => {
    const part = reads.area(step.image)
    if (!part) return
    const { image, components } = partOf(context, step, part)
    const reading = { channel: 0, missing: components[0]?.missing ?? [] }
    const buffer = scratch()
    return ownValue(context, {
      key: `${image.key}:clipped ${range.key}`,
      name: 'clipped share',
      needs: [range],
      image,
      block: 256,
      bytes: 0,
      begin([made]) {
        const [black = 0, white = 0] = given(made, Float64Array)
        let present = 0
        let clipped = 0
        let missing = 0
        return {
          add(tile) {
            const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
            for (let i = 0; i < samples.length; i++) {
              const value = samples[i] ?? 0
              if (Number.isNaN(value)) {
                missing++
                continue
              }
              present++
              if (value < black || value > white) clipped++
            }
          },
          finish: () =>
            new Finding(
              `${name} shows ${short(black)} to ${short(white)} and clips ${percent(clipped, present || 1)}${missing ? `, with ${percent(missing, present + missing)} missing` : ''}`,
            ),
        }
      },
    })
  }
