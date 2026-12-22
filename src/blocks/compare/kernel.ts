import type { EngineValue } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { shared } from '../shared/align.ts'
import { rangeOf } from '../shared/histogram.ts'
import { digitsNote } from '../shared/measured.ts'
import { collectRuns, Runs, runBytes } from '../shared/runs.ts'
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
  type Layout,
  ownValue,
  type Range,
  type Step,
  stepKey,
  withoutObjects,
} from '../step.ts'
import { Changes, changeBytes, changeTable, countChanges } from './changes.ts'
import { differenceImage, Extent, type Pair } from './difference.ts'
import { matchTable } from './objects.ts'
import { layoutOf, pictureOf, Scale } from './picture.ts'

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
            const ends = all.flatMap(({ finiteCount, minimum, maximum }) =>
              finiteCount ? [minimum, maximum] : [],
            )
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
function objectsOf(context: Context, key: string, a: Step, b: Step) {
  const runs = [a, b].map(({ image, components }, i) =>
    ownValue(context, {
      key: `${key} objects ${i}`,
      needs: [],
      image,
      block: 256,
      bytes: runBytes(image.width, image.height),
      begin: (_needs, grow) =>
        collectRuns(
          image.width,
          image.height,
          { channel: 0, missing: components[0]?.missing ?? [] },
          { stored: true, corners: true },
          grow,
        ),
    }),
  )
  return derived(context, `${key}:table`, runs, ([one, two]) =>
    matchTable(given(one, Runs), given(two, Runs), a.image, a.layout),
  )
}

/** Compare an image with another one. The table has the numbers, and the picture shows both. */
export function connect(whole: Step, values: OperationJsonObject, context: Context): Step {
  const other = context.others?.get('with')
  if (!other) throw invalidInput('Set "with" to an image.')
  const [a, b] = shared(context, whole, other, 'with')
  const key = stepKey(whole, context, values)
  const kinds = [a.image.kind, b.image.kind]
  const numbered = kinds.filter((kind) => kind === 'labels').length
  if (numbered === 1)
    throw invalidInput(
      `One image holds numbered objects and the other one ${kindNames[kinds[0] === 'labels' ? b.image.kind : a.image.kind]}. Use objects on both, or on none of them.`,
    )
  const { image } = a
  const panels = layoutOf(image.width, image.height, Number(values.size))
  const notes = [...a.notes, ...digitsNote(image, context)]
  if (panels.factor > 1)
    notes.push(
      `Step ${context.step} (${context.block}) shows the images at 1/${panels.factor} of their size. The numbers count every pixel.`,
    )
  const pair = pairOf(a, b)
  const range: Range | undefined = numbered ? [0, 1] : undefined
  const extent = extentOf(context, `${key}:extent`, [a, b])
  const apart = differenceImage(context, `${key}:difference`, a.image, b.image, pair, extent)
  const changes = ownValue(context, {
    key: `${key}:changes`,
    needs: [],
    image: apart,
    block: 256,
    bytes: changeBytes(apart),
    begin: () => countChanges(apart),
  })
  const table = numbered
    ? objectsOf(context, key, a, b)
    : derived(context, `${key}:table`, [changes], ([made]) =>
        changeTable(given(made, Changes), image, pair.a.length, a.layout, a.components[0]?.unit),
      )
  const scale = range
    ? derived(context, `${key}:scale`, [], () => new Scale(range, 1))
    : derived(context, `${key}:scale`, [rangeOf(context, a), changes], ([shown, made]) => {
        const [black = 0, white = 1] = given(shown, Float64Array)
        const { largest, sum, different } = given(made, Changes)
        // One extreme pixel must not hide all others.
        const usual = (3 * sum) / Math.max(1, different * pair.a.length)
        return new Scale([black, white], Math.min(largest, usual) || 1)
      })
  const drawn = ({ image, ...step }: Step) => ({
    image,
    readings: readingsOf(colors({ image, ...step })),
  })
  const picture = pictureOf(context, key, drawn(a), drawn(b), panels, scale)
  const axis = (id: string, length: number): Layout['axes'][0] => ({
    id,
    length,
    kind: 'space',
    coordinates: { type: 'index' },
  })
  const { planes: _planes, ...rest } = withoutObjects(a)
  const byte: Range = [0, 255]
  return {
    ...rest,
    image: picture,
    components: (['red', 'green', 'blue'] as const).map((id) => ({ id, kind: id, missing: [] })),
    ranges: [byte, byte, byte],
    layout: {
      ...{ x: 0, y: 0, scaleX: 1, scaleY: 1, factorX: 1, factorY: 1 },
      axes: [axis('x', panels.width), axis('y', panels.height)],
    },
    table,
    notes,
  }
}
