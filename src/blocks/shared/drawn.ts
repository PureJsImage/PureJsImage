import { arrays } from '../../engine/tile.ts'
import type { EngineImage, EngineValue, ImageKind } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import {
  type Context,
  derived,
  given,
  kindNames,
  oneComponent,
  ownImage,
  ownValue,
  type Step,
} from '../step.ts'
import { collectRuns, drawRuns, joinRuns, Rows, Runs, runBytes } from './runs.ts'

/** The kind of a source is known only when the file is open, so a block checks it here. */
export function needKind(
  { block }: Context,
  { kind }: EngineImage,
  accepted: readonly ImageKind[],
  fix = 'Use threshold first.',
) {
  if (!accepted.includes(kind))
    throw invalidInput(
      `${block} needs ${accepted.map((item) => kindNames[item]).join(' or ')}, and this image holds ${kindNames[kind]}. ${fix}`,
    )
}

/** The marked pixels of a mask, or the objects of a label image. */
export function rowsOf(context: Context, step: Step): EngineValue<Rows> {
  if (step.runs) return step.runs
  const { image, components } = step
  const { width, height } = image
  const labels = image.kind === 'labels'
  const reading = { channel: 0, missing: components[0]?.missing ?? [] }
  return ownValue(context, {
    key: `${image.key}:runs`,
    needs: [],
    image,
    block: 256,
    bytes: runBytes(width, height),
    begin: (_needs, grow) => collectRuns(image, reading, labels, grow),
  })
}

/** Numbered objects. Touching pixels of a mask are one object. Labels stay apart. */
export function objectsOf(context: Context, step: Step, corners: boolean): EngineValue<Runs> {
  const rows = rowsOf(context, step)
  const key = `${rows.key}:objects${step.image.kind === 'labels' ? '' : corners ? 8 : 4}`
  return derived(context, key, [rows], ([made], grow) => {
    const found = given(made, Rows)
    if (found instanceof Runs) return found
    grow(4 * found.from.length)
    return joinRuns(found, corners)
  })
}

const components = {
  mask: { id: 'mask', kind: 'scalar', missing: [] },
  labels: { id: 'label', kind: 'scalar', missing: [] },
} as const

/** A step whose image is drawn from `runs`. The pixels before this step are not read again. */
export function drawn(
  context: Context,
  input: Step,
  key: string,
  runs: EngineValue<Rows>,
  kind: 'mask' | 'labels',
): Step {
  const { width, height, place } = input.image
  const type =
    kind === 'mask'
      ? 'uint8'
      : input.image.kind === 'labels' &&
          (input.image.type === 'int64' || input.image.type === 'uint64')
        ? input.image.type
        : 'uint32'
  const image = ownImage(context, {
    key,
    width,
    height,
    place,
    channels: 1,
    type,
    kind,
    keep: false,
    inputs: [],
    values: [runs],
    needs: (area) => area,
    compute(area, _inputs, [value]) {
      const data = new arrays[type](area.width * area.height)
      drawRuns(given(value, Rows), area, data)
      return { ...area, channels: 1, stride: area.width, data }
    },
  })
  const range = kind === 'mask' ? ([0, 1] as const) : undefined
  return { ...oneComponent(input, image, components[kind], range), runs }
}
