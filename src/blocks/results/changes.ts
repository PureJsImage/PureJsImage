import { alphaChanges, blankChanges, change } from '../../convert/report.ts'
import { arrays } from '../../engine/tile.ts'
import type { SampleType } from '../../engine/types.ts'
import type { Change, OutputOptions, PictureFormat } from '../../programs/types.ts'
import { percent, short } from '../shared/words.ts'
import type { Step } from '../step.ts'
import type { Drawing, Painting } from './picture.ts'

const upper = (text: string) => `${text[0]?.toUpperCase()}${text.slice(1)}`
const bitsOf = (type: SampleType) => 8 * arrays[type].BYTES_PER_ELEMENT

/** Size of a pixel along both axes, for a file that states it. */
export function pixelSize({ layout }: Step): string | undefined {
  const [across, down] = layout.axes.map(({ unit, coordinates }) =>
    unit &&
    coordinates.type === 'linear' &&
    coordinates.step !== 0 &&
    Number.isFinite(coordinates.step)
      ? { unit, step: short(Math.abs(coordinates.step)) }
      : undefined,
  )
  if (!across || !down) {
    const one = across ?? down
    return one && `${one.step} ${one.unit}`
  }
  return across.unit === down.unit
    ? `${across.step} x ${down.step} ${down.unit}`
    : `${across.step} ${across.unit} x ${down.step} ${down.unit}`
}

/** That the output has no pixel size. A size that only the format assumes is no loss. */
export function sizeChanges(step: Step): Change[] {
  const assumed = step.layout.axes.some(({ calibration = [] }) =>
    [calibration].flat().some(({ kind }) => kind === 'format-default'),
  )
  const size = assumed ? undefined : pixelSize(step)
  return size ? [change('UNITS_DROPPED', `The pixel size of ${size} was left out.`)] : []
}

export const northMessage = change(
  'TURNED',
  'Drawn with north at the top. The file stores the southern row first, and a region counts from that row.',
)

export function picturePosition(step: Step): Change[] {
  return step.map
    ? [change('POSITION_DROPPED', 'The file has a place on a map. The output has none.')]
    : sizeChanges(step)
}

export function pictureUnits({ components }: Step): Change[] {
  const changes: Change[] = []
  const units = new Set(
    components.map((item) => item.unit ?? item.conversion?.unit).filter(Boolean),
  )
  if (units.size)
    changes.push(
      change(
        'UNITS_DROPPED',
        `The picture leaves out the units of the values (${[...units].join(', ')}).`,
      ),
    )
  return changes
}

/** What a picture no longer says about the samples it was made from. */
export function pictureChanges(
  { step, turned }: Drawing,
  { range, painted, seen }: Painting,
  {
    format,
    palette,
    background,
  }: Pick<OutputOptions, 'palette' | 'background'> & { readonly format: PictureFormat },
): Change[] {
  const { image, components, window } = step
  const { stored = image.type } = step
  const { kind } = image
  const changes: Change[] = []
  if (turned) changes.push(northMessage)
  if (range) {
    const [low, high] = range.map(short)
    const unit = components[0]?.unit ? ` ${components[0].unit}` : ''
    const colored = palette && palette !== 'grayscale'
    const colors = colored
      ? `the colors of ${palette}`
      : components[0]?.whiteIsZero
        ? 'white to black'
        : 'black to white'
    changes.push(
      change(
        'VALUES_TO_COLORS',
        `Values from ${low} to ${high}${unit} are shown as ${colors}. ${
          window ? `${window.text} ` : ''
        }${colored && window?.curve ? 'The colors follow the values in equal steps. ' : ''}${
          painted.clipped
            ? `${upper(percent(painted.clipped, painted.present))} of the samples lie outside.`
            : 'No sample lies outside.'
        }`,
      ),
    )
  }
  if (kind === 'labels')
    changes.push(change('VALUES_TO_COLORS', 'The numbers of the objects became colors.'))
  if (kind !== 'labels' && bitsOf(stored) > seen.bits)
    changes.push(
      change('PRECISION_REDUCED', `${bitsOf(stored)} bits for each sample became ${seen.bits}.`),
    )
  changes.push(...pictureUnits(step))
  const { missing } = painted
  if (missing)
    changes.push(
      change(
        'MISSING_SAMPLES',
        `${upper(percent(missing, painted.present + missing))} of the samples are missing. They have the color ${background ?? '#000000'}.`,
      ),
    )
  changes.push(...picturePosition(step))
  changes.push(...alphaChanges(seen, format, background))
  changes.push(...blankChanges(seen, !!background || format === 'jpeg'))
  return changes
}
