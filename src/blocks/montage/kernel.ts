import { blankTile } from '../../engine/tile.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { rangeOf } from '../shared/histogram.ts'
import { panel } from '../shared/panel.ts'
import { colored } from '../shared/rgb.ts'
import { northFirst } from '../shared/turn.ts'
import { type Context, ownImage, pictureLayout, type Step, stepKey } from '../step.ts'

async function captions(
  names: readonly unknown[],
  across: number,
  down: number,
  background: number,
  scale: number,
) {
  const { contrast, labels, letterSize } = await import('../shared/label.ts')
  const make = labels()
  const font = Math.max(1, Math.round(letterSize(across * scale, down * scale) / scale))
  const minimum = Math.max(1, Math.round(8 / scale))
  const pad = Math.ceil(font / 3)
  const lines = names.map((name) => make(String(name), across - 2 * pad, Infinity, font, minimum))
  return {
    lines,
    pad,
    color: contrast(background),
    height: 2 * pad + Math.max(...lines.map((line) => line.height)),
  }
}

export async function connect(
  input: Step,
  values: OperationJsonObject,
  context: Context,
): Promise<Step> {
  const images = [...(context.others?.values() ?? [])]
  if (!images.some((step) => step.image.key === input.image.key))
    throw invalidInput(
      'Include the image before montage in "images". Give that step a name, or use "source" for the opened image.',
    )
  const names = Array.isArray(values.labels) ? values.labels : undefined
  if (names && names.length !== images.length)
    throw invalidInput('Give one label per picture in "labels".')
  const notes = [...input.notes]
  const steps: Step[] = []
  const scale = context.viewScale ?? 1
  const resize =
    typeof values.size === 'number'
      ? {
          size: Math.max(1, Math.ceil(values.size / scale)),
          shrink: (await import('../resize/kernel.ts')).shrink,
        }
      : undefined
  for (const [i, original] of images.entries()) {
    let step = original
    if (resize) {
      const { size, shrink } = resize
      const smaller = await context.panel?.(original, size)
      if (smaller) {
        step = smaller.step
        notes.push(
          `Step ${context.step} (montage) read picture ${i + 1} at level ${smaller.level}.`,
        )
      }
      step = shrink(step, { width: size, height: size }, context)
    }
    steps.push(northFirst(context, step))
  }
  const across = Math.max(...steps.map((step) => step.image.width))
  const down = Math.max(...steps.map((step) => step.image.height))
  const columns = Math.min(
    images.length,
    Number(values.columns ?? Math.ceil(Math.sqrt(images.length))),
  )
  const rows = Math.ceil(images.length / columns)
  const gap = Math.round(
    typeof values.gap === 'number' ? values.gap / scale : Math.min(across, down) / 40,
  )
  const background = Number.parseInt(String(values.background).slice(1), 16)
  const red = background >> 16
  const green = (background >> 8) & 255
  const blue = background & 255
  const labels = names ? await captions(names, across, down, background, scale) : undefined
  const extra = labels?.height ?? 0
  const width = columns * across + (columns - 1) * gap
  const height = rows * (down + extra) + (rows - 1) * gap
  if (!Number.isSafeInteger(width * height * 3)) throw invalidInput('Use a smaller montage size.')
  const cells = steps.map((step, i) => {
    const left = (i % columns) * (across + gap),
      top = Math.floor(i / columns) * (down + extra + gap)
    const { width, height } = step.image
    return {
      left,
      top,
      x: left + Math.floor((across - width) / 2),
      y: top + Math.floor((down - height) / 2),
      width,
      height,
      copy: panel(step, background),
    }
  })
  const key = stepKey(input, context, values)
  const image = ownImage(context, {
    key,
    width,
    height,
    place: { space: `pixels of montage ${key}`, x: 0, y: 0, stepX: 1, stepY: 1 },
    channels: 3,
    type: 'uint8',
    kind: 'color',
    keep: false,
    scratch: 16,
    inputs: steps.map((step) => step.image),
    values: steps.map((step) => rangeOf(context, step)),
    needs(area, i) {
      const cell = cells[i]
      if (!cell) throw invalidInput('Missing picture in montage.')
      const x = Math.max(0, area.x - cell.x),
        y = Math.max(0, area.y - cell.y)
      const width = Math.min(cell.width, area.x + area.width - cell.x) - x
      const height = Math.min(cell.height, area.y + area.height - cell.y) - y
      return width > 0 && height > 0 ? { x, y, width, height } : { x: 0, y: 0, width: 0, height: 0 }
    },
    compute(area, tiles, levels) {
      const output = blankTile({ channels: 3, type: 'uint8' }, area)
      const { data } = output
      for (let i = 0; i < data.length; i += 3) {
        data[i] = red
        data[i + 1] = green
        data[i + 2] = blue
      }
      for (const [i, cell] of cells.entries()) {
        const tile = tiles[i]
        if (tile?.width) cell.copy(tile, levels[i], output, cell.x, cell.y)
        const line = labels?.lines[i]
        if (line && labels)
          line.paint(
            output,
            cell.left + Math.floor((across - line.width) / 2),
            cell.top + down + labels.pad,
            labels.color,
          )
      }
      return output
    },
  })
  const { map: _map, southFirst: _south, earlier: _earlier, ...rest } = colored(input, image)
  return {
    ...rest,
    layout: {
      ...pictureLayout(key, width, height),
      factorX: scale,
      factorY: scale,
      scaleX: scale,
      scaleY: scale,
    },
    notes,
  }
}
