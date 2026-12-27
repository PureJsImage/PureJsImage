import type { EngineValue } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { shared } from '../shared/align.ts'
import { objectsOf } from '../shared/drawn.ts'
import { Finding } from '../shared/findings.ts'
import { rangeOf } from '../shared/histogram.ts'
import { digitsNote, preciseValues } from '../shared/measured.ts'
import { Runs } from '../shared/runs.ts'
import type { Reading } from '../shared/window.ts'
import { summarize } from '../statistics/kernel.ts'
import {
  type Component,
  type Context,
  colors,
  componentList,
  derived,
  given,
  kindNames,
  ownValue,
  pictureLayout,
  type Range,
  type Step,
  stepKey,
  withoutObjects,
} from '../step.ts'
import { Table } from '../table.ts'
import { Alignment, alignment, lessDetail, softened, warped } from './align.ts'
import { Changes, changeBytes, changeTable, countChanges } from './changes.ts'
import { differenceImage, Extent, type Pair } from './difference.ts'
import { filterOf } from './filter.ts'
import { matchTable } from './objects.ts'
import { layoutOf, pictureOf, Scale } from './picture.ts'
import { reportText } from './report.ts'

const readingsOf = (components: readonly Component[]): readonly Reading[] =>
  components.map(({ missing }, channel) => ({ channel, missing }))

/** Black and white of the samples, or the smallest and the largest one of both images. */
function extentOf(context: Context, key: string, steps: readonly Step[]): EngineValue<Extent> {
  const known = steps.flatMap(({ ranges = [] }) => ranges.slice(0, 1))
  if (known.length === steps.length)
    return derived(context, key, [], () => {
      const ends = known.flat()
      return new Extent(Math.min(...ends), Math.max(...ends))
    })
  const scans = steps.map((step, i) => {
    const { image } = step
    return ownValue(context, {
      key: `${key} ${i}`,
      needs: [],
      image,
      block: 256,
      bytes: 0,
      begin() {
        const scans = readingsOf(colors(step)).map(summarize)
        return {
          add(tile) {
            for (const { add } of scans) add?.(tile)
          },
          async finish() {
            const all = await Promise.all(scans.map((scan) => scan.finish()))
            const ends = all.flatMap(({ finiteCount, min, max }) => (finiteCount ? [min, max] : []))
            return ends.length ? new Extent(Math.min(...ends), Math.max(...ends)) : undefined
          },
        }
      },
    })
  })
  return derived(context, key, scans, (made) => {
    const ends = made.flatMap((one) => (one instanceof Extent ? [one.low, one.high] : []))
    return ends.length ? new Extent(Math.min(...ends), Math.max(...ends)) : new Extent(0, 1)
  })
}

/** Components of the other image, one for each of this one. Gray is used for every color. */
function pairOf(a: Step, b: Step): Pair {
  const [own, other] = [colors(a), colors(b)]
  if (own.length !== other.length && own.length !== 1 && other.length !== 1)
    throw invalidInput(
      `The two images have different numbers of values per pixel: ${componentList(own)}, and ${componentList(other)} in "with". Use one or the same number.`,
    )
  const count = Math.max(own.length, other.length)
  const pick = (step: Step, list: readonly Component[]) => {
    const readings = readingsOf(list)
    const color = Array.from({ length: count }, (_, c) => readings[c] ?? readings[0])
    const alpha = readingsOf(step.components).slice(list.length)
    return { color, alpha: alpha[0] }
  }
  const [first, second] = [pick(a, own), pick(b, other)]
  const transparent = first.alpha || second.alpha
  const opaque = a.ranges?.[0]?.[1] ?? b.ranges?.[0]?.[1] ?? 1
  return {
    a: [...first.color, ...(transparent ? [first.alpha] : [])],
    b: [...second.color, ...(transparent ? [second.alpha] : [])],
    colors: count,
    opaque,
  }
}

/** Count matching objects in both images. */
function matched(context: Context, key: string, a: Step, b: Step) {
  const runs = [a, b].map((step) => objectsOf(context, step, true))
  return derived(context, `${key}:table`, runs, ([one, two]) =>
    matchTable(given(one, Runs), given(two, Runs), a.image, a.layout),
  )
}

function positionText({ found: { kind, reason, scale } }: Alignment) {
  const less =
    scale < lessDetail
      ? ` "with" is ${Number((1 / scale).toPrecision(3))} times smaller, so detail that it cannot hold is left out of the comparison.`
      : ''
  return `${kind === 'copy' ? 'One picture is a copy of the other. ' : ''}${reason}${less}`
}

/** Compare an image with another one. The table has the numbers, and the picture shows both. */
export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const second = context.others?.get('with')
  if (!second) throw invalidInput('Set "with" to an image.')
  const whole = preciseValues(input)
  const other = preciseValues(second)
  const key = stepKey(whole, context, values)
  const fit = values.align === 'auto' ? alignment(context, `${key}/align`, whole, other) : undefined
  const [a, b] = fit
    ? ([whole, warped(context, `${key}/warped`, whole, other, fit)] as const)
    : shared(context, whole, other, 'with')
  const filter = filterOf(values)
  const color =
    a.image.kind === 'color' &&
    b.image.kind === 'color' &&
    colors(a).length === 3 &&
    colors(b).length === 3

  const automatic =
    values.tolerance === undefined &&
    [whole, other].every(
      ({ image, components }) =>
        image.type === 'uint8' &&
        (image.kind === 'color' ||
          (image.kind === 'values' && image.channels === 1 && components[0]?.kind === 'intensity')),
    )
  const kinds = [a.image.kind, b.image.kind]
  const numbered = kinds.filter((kind) => kind === 'labels').length
  if (numbered && (fit || values.ignore || values.tolerance !== undefined))
    throw invalidInput('Compare numbered objects without align, ignore or tolerance.')
  if (numbered === 1)
    throw invalidInput(
      `One image holds numbered objects and the other one ${kindNames[kinds[0] === 'labels' ? b.image.kind : a.image.kind]}. Use objects on both, or on none of them.`,
    )
  const { image } = a
  const panels = layoutOf(image.width, image.height, Number(values.size), a.southFirst)
  const notes = [
    ...a.notes,
    ...digitsNote(image, context),
    ...(image.type === b.image.type ? [] : digitsNote(b.image, context)),
  ]
  if (fit)
    notes.push(
      'Automatic alignment maps this image to "with". See turn, scale, mirrored, same and the other coordinates in the table.',
    )
  const clear = [a, b].map(({ components }) => components.at(-1)?.kind === 'alpha')
  if (clear[0] !== clear[1])
    notes.push(
      `Only ${clear[0] ? 'this image' : 'the image "with"'} can have transparent pixels. If it has some, they count as different, also when the colors are equal.`,
    )
  if (panels.factor > 1)
    notes.push(
      `Step ${context.step} (${context.block}) shows the images at 1/${panels.factor} of their size. The numbers count every pixel.`,
    )
  const pair = pairOf(a, b)
  const range: Range | undefined = numbered ? [0, 1] : undefined
  const extent = extentOf(context, `${key}:extent`, [a, b])
  const apart = differenceImage(
    context,
    `${key}:difference`,
    fit ? softened(context, `${key}/softened`, a, other, fit).image : a.image,
    b.image,
    pair,
    extent,
    filter,
    color,
    fit,
    other.image,
    automatic,
  )
  const changes = ownValue(context, {
    key: `${key}:changes`,
    needs: fit ? [fit] : [],
    image: apart,
    block: 256,
    bytes: changeBytes(apart),
    begin: ([aligned], grow) =>
      countChanges(apart, grow, fit ? given(aligned, Alignment) : undefined, filter.tolerance),
  })
  const table = numbered
    ? matched(context, key, a, b)
    : derived(context, `${key}:table`, fit ? [changes, fit] : [changes], ([made, aligned]) =>
        changeTable(
          given(made, Changes),
          a.layout,
          a.components[0]?.unit,
          color,
          fit ? given(aligned, Alignment).found : undefined,
          other,
        ),
      )
  const scale = range
    ? derived(context, `${key}:scale`, [], () => new Scale(range, 1))
    : derived(context, `${key}:scale`, [rangeOf(context, a), changes], ([shown, made]) => {
        const [low = 0, high = 1] = given(shown, Float64Array)
        const { whole, noise } = given(made, Changes)
        const { largest, sum, different } = whole
        // One extreme pixel must not hide all others.
        const usual = (3 * sum) / Math.max(1, different)
        return new Scale([low, high], Math.min(largest, usual) || 1, noise)
      })
  const drawn = ({ image, ...step }: Step) => ({
    image,
    readings: readingsOf(colors({ image, ...step })),
    gray: step.components[0],
  })
  const picture = pictureOf(
    context,
    key,
    drawn(a),
    drawn(b),
    pair,
    panels,
    scale,
    filter,
    fit,
    other.image,
  )
  const { planes: _planes, map: _map, earlier: _earlier, ...rest } = withoutObjects(a)
  const byte: Range = [0, 255]
  return {
    ...rest,
    image: picture,
    components: (['red', 'green', 'blue'] as const).map((id) => ({ id, kind: id, missing: [] })),
    ranges: [byte, byte, byte],
    layout: {
      ...pictureLayout(key, panels.width, panels.height),
      // The scale says whether the numbers come from all pixels of the file.
      scaleX: a.layout.scaleX,
      scaleY: a.layout.scaleY,
    },
    table,
    ...(numbered
      ? {}
      : {
          sheet: async (platform) =>
            (await import('./sheet.ts')).sheetOf(
              context,
              key,
              { after: a, before: fit ? other : b, changes, fit },
              platform,
            ),
        }),
    ...(fit || automatic
      ? {
          found: derived(
            context,
            `${key}:report`,
            [table, ...(automatic ? [changes] : []), ...(fit ? [fit] : [])],
            ([numbers, ...made]) => {
              const all = made.find((one) => one instanceof Changes)
              const aligned = made.find((one) => one instanceof Alignment)
              return new Finding(
                [
                  ...(all ? [reportText(all, given(numbers, Table))] : []),
                  ...(aligned ? [positionText(aligned)] : []),
                ]
                  .filter(Boolean)
                  .join('. '),
              )
            },
          ),
        }
      : {}),
    notes,
  }
}
