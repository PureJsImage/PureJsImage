import { change } from '../../convert/report.ts'
import { arrays } from '../../engine/tile.ts'
import type { SampleType } from '../../engine/types.ts'
import type { Change, OutputOptions } from '../../programs/types.ts'
import type { Step } from '../step.ts'
import type { Drawing, Painting } from './picture.ts'

/** A number for a sentence, without digits that nobody can read. */
const short = (value: number) => String(Number(value.toPrecision(6)))
const percent = (part: number, all: number) => {
  const share = (100 * part) / all
  return part && share < 0.1 ? 'Less than 0.1%' : `${Number(share.toFixed(1))}%`
}
const bitsOf = (type: SampleType) => 8 * arrays[type].BYTES_PER_ELEMENT

/** Size of a pixel along both axes, for a file that states it. */
export function pixelSize({ layout }: Step): string | undefined {
  const [across, down] = layout.axes.map(({ unit, coordinates }) =>
    unit && coordinates.type === 'linear'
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

export const northMessage = change(
  'TURNED',
  'Drawn with north at the top. The file stores the southern row first.',
)

/** What a picture no longer says about the samples it was made from. */
export function pictureChanges(
  { step, turned, hasAlpha }: Drawing,
  { range, painted, seen }: Painting,
  { format, palette, background }: OutputOptions,
): Change[] {
  const { image, components, map } = step
  const { kind, type } = image
  const changes: Change[] = []
  if (turned) changes.push(northMessage)
  if (range) {
    const [black, white] = range.map(short)
    const unit = components[0]?.unit ? ` ${components[0].unit}` : ''
    const colors =
      palette && palette !== 'grayscale' ? `the colors of ${palette}` : 'black to white'
    changes.push(
      change(
        'VALUES_TO_COLORS',
        `Values from ${black} to ${white}${unit} are shown as ${colors}. ${
          painted.clipped
            ? `${percent(painted.clipped, painted.present)} of the samples lie outside.`
            : 'No sample lies outside.'
        }`,
      ),
    )
  }
  if (kind === 'labels')
    changes.push(change('VALUES_TO_COLORS', 'The numbers of the objects became colors.'))
  if (kind !== 'labels' && bitsOf(type) > seen.bits)
    changes.push(
      change('PRECISION_REDUCED', `${bitsOf(type)} bits for each sample became ${seen.bits}.`),
    )
  const total = image.width * image.height * image.channels
  const missing = kind === 'labels' ? 0 : total - painted.present
  if (missing)
    changes.push(
      change(
        'UNITS_DROPPED',
        `${percent(missing, total)} of the samples are missing. They have the color ${background ?? '#000000'}.`,
      ),
    )
  const size = map ? undefined : pixelSize(step)
  if (size) changes.push(change('UNITS_DROPPED', `The pixel size of ${size} was left out.`))
  if (map)
    changes.push(change('POSITION_DROPPED', 'The file has a place on a map. The output has none.'))
  if (hasAlpha && seen.transparent && format === 'jpeg')
    changes.push(
      change('ALPHA_FLATTENED', `JPEG has no transparency. It was filled with ${background}.`),
    )
  if (seen.partial && format === 'gif')
    changes.push(
      change(
        'ALPHA_FLATTENED',
        'GIF has no partly transparent pixels. They became clear or solid.',
      ),
    )
  if (seen.blank)
    changes.push(
      change(
        'BLANK_OUTPUT',
        seen.empty ? 'Every pixel is transparent.' : 'Every pixel has the same color.',
      ),
    )
  return changes
}
