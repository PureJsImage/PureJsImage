import { blankTile } from '../../engine/tile.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { rangeOf } from '../shared/histogram.ts'
import { contrast, draw, labels, letterSize, rgb } from '../shared/label.ts'
import { panel } from '../shared/panel.ts'
import { colored } from '../shared/rgb.ts'
import { northFirst } from '../shared/turn.ts'
import { type Context, ownImage, type Step, stepKey } from '../step.ts'

export function annotate(
  input: Step,
  values: OperationJsonObject,
  context: Context,
  text: string,
  bar: number,
): Step {
  const step = northFirst(context, input)
  const { width, height, place } = step.image
  const scale = context.viewScale ?? 1
  const full = Number(values.size ?? letterSize(width * scale, height * scale))
  const size = Math.max(1, Math.round(full / scale))
  const pad = Math.max(1, Math.round(size / 4))
  const thick = bar ? Math.max(1, Math.round(Math.max(2, Math.round(full / 5)) / scale)) : 0
  const extra = bar ? thick + pad : 0
  const label = labels()(
    text,
    width - 4 * pad,
    height - 4 * pad - extra,
    size,
    values.size === undefined ? Math.max(1, Math.round(8 / scale)) : size,
  )
  const w = Math.max(label.width, bar) + 2 * pad
  const h = label.height + extra + 2 * pad
  if (w + 2 * pad > width) throw invalidInput('The scale bar does not fit. Use a shorter length.')
  const position = String(values.position)
  const x = position.endsWith('right') ? width - w - pad : pad
  const y = position.startsWith('bottom') ? height - h - pad : pad
  const color = rgb(String(values.color))
  const copy = panel(step)
  const image = ownImage(context, {
    key: stepKey(step, context, values),
    width,
    height,
    place,
    channels: 3,
    type: 'uint8',
    kind: 'color',
    keep: false,
    inputs: [step.image],
    values: [rangeOf(context, step)],
    scratch: 16,
    needs: (area) => area,
    compute(area, [tile], [levels]) {
      if (!tile) throw invalidInput('A label needs an image.')
      const output = blankTile({ channels: 3, type: 'uint8' }, area)
      copy(tile, levels, output)
      draw(output, { x, y, width: w, height: h }, contrast(color))
      label.paint(output, x + Math.floor((w - label.width) / 2), y + pad, color)
      if (bar)
        draw(
          output,
          { x: x + Math.floor((w - bar) / 2), y: y + h - thick - pad, width: bar, height: thick },
          color,
        )
      return output
    },
  })
  return colored(step, image)
}
