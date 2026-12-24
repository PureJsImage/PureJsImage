import { blankTile } from '../../engine/tile.ts'
import type { Area, EngineImage, EngineValue, Place } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { ScientificAxisDescriptor } from '../../scientific/dataset.ts'
import {
  type Context,
  type Layout,
  movedAxis,
  ownImage,
  ownValue,
  type Step,
  under,
  wholeArea,
  windowOf,
  withoutObjects,
} from '../step.ts'
import { orient, type Turn } from './orient.ts'

/** The same axis from its other end. */
function backwards(axis: ScientificAxisDescriptor): ScientificAxisDescriptor {
  const { coordinates, entries, length } = axis
  const reverse = <T>(values: readonly T[]) => [...values].reverse()
  const from = () => {
    if (coordinates.type === 'lookup')
      return { ...coordinates, values: reverse(coordinates.values) }
    if (coordinates.type === 'labels')
      return { ...coordinates, values: reverse(coordinates.values) }
    const { origin, step } = coordinates.type === 'linear' ? coordinates : { origin: 0, step: 1 }
    return { type: 'linear' as const, origin: origin + (length - 1) * step, step: -step }
  }
  return {
    ...movedAxis(axis, length, from()),
    ...(entries ? { entries: reverse(entries) } : {}),
  }
}

const turnedSpace = ', turned'
/** Images whose rows and columns changed places only fit each other. */
export const swappedSpace = (space: string) =>
  space.endsWith(turnedSpace) ? space.slice(0, -turnedSpace.length) : `${space}${turnedSpace}`

/** Forget what only a reader knows about how an image is stored. */
export function withoutTiles(image: EngineImage) {
  const { tile: _tile, forward: _forward, ahead: _ahead, scratch: _scratch, ...rest } = image
  return rest
}

/** Where the turned pixels lie. A position still belongs to the same pixel. */
function turnedPlace(place: Place, { width, height }: Area, { swap, flipX, flipY }: Turn): Place {
  const across = { first: place.x, step: place.stepX, length: width }
  const down = { first: place.y, step: place.stepY, length: height }
  const side = ({ first, step, length }: typeof across, flip: boolean) =>
    flip ? { first: first + length * step, step: -step } : { first, step }
  const x = side(swap ? down : across, flipX)
  const y = side(swap ? across : down, flipY)
  return {
    space: swap ? swappedSpace(place.space) : place.space,
    x: x.first,
    y: y.first,
    stepX: x.step,
    stepY: y.step,
  }
}

function turnedLayout(layout: Layout, { swap, flipX, flipY }: Turn): Layout {
  const { x, y, scaleX, scaleY, factorX, factorY, axes, swapped, picture } = layout
  const across = { first: x, scale: scaleX, factor: factorX, axis: axes[0] }
  const down = { first: y, scale: scaleY, factor: factorY, axis: axes[1] }
  const side = ({ first, scale, factor, axis }: typeof across, flip: boolean) =>
    flip
      ? { first: -(first + axis.length), scale: -scale, factor, axis: backwards(axis) }
      : { first, scale, factor, axis }
  const a = side(swap ? down : across, flipX)
  const b = side(swap ? across : down, flipY)
  return {
    x: a.first,
    y: b.first,
    scaleX: a.scale,
    scaleY: b.scale,
    factorX: a.factor,
    factorY: b.factor,
    axes: [a.axis, b.axis],
    ...(swap !== (swapped === true) ? { swapped: true } : {}),
    ...(picture ? { picture } : {}),
  }
}

/**
 * A file that can only be decoded from top to bottom is read in that order first. The engine keeps
 * its tiles as far as memory allows, so an image that begins at the bottom does not start the
 * decoder again for every row of tiles.
 */
export function readDown(context: Context, image: EngineImage, area: Area): readonly EngineValue[] {
  if (!area.width || !area.height) return []
  if (!image.forward)
    return image.inputs.flatMap((input, i) => readDown(context, input, image.needs(area, i)))
  const { x, y, width, height } = area
  const rows = ownImage(context, {
    ...withoutTiles(image),
    key: `${image.key}/rows ${x} ${y} ${width} ${height}`,
    width,
    height,
    keep: false,
    inputs: [image],
    values: [],
    needs: (part) => ({ ...part, x: part.x + x, y: part.y + y }),
    compute(part, [tile]) {
      if (!tile) throw invalidInput('There are no rows to read')
      return { ...tile, x: part.x, y: part.y }
    },
  })
  return [
    ownValue(context, {
      key: rows.key,
      name: 'rows in order',
      needs: [],
      image: rows,
      block: 256,
      bytes: 0,
      begin: () => ({ add() {}, finish: () => true }),
    }),
  ]
}

/** The same pixels in another order. Positions, axes and the table still refer to the source. */
export function turned(context: Context, step: Step, key: string, turn: Turn): Step {
  const { image, layout, ...rest } = withoutObjects(step)
  const { table, map } = step
  const { swap, flipX, flipY } = turn
  const width = swap ? image.height : image.width
  const height = swap ? image.width : image.height
  return {
    ...rest,
    ...windowOf(step),
    image: ownImage(context, {
      ...withoutTiles(image),
      key,
      width,
      height,
      place: turnedPlace(image.place, { ...image, x: 0, y: 0 }, turn),
      keep: false,
      inputs: [image],
      values: swap || flipY ? readDown(context, image, wholeArea(image)) : [],
      needs(area) {
        const x = flipX ? width - area.x - area.width : area.x
        const y = flipY ? height - area.y - area.height : area.y
        return swap
          ? { x: y, y: x, width: area.height, height: area.width }
          : { x, y, width: area.width, height: area.height }
      },
      compute(area, [tile]) {
        if (!tile) throw invalidInput('There are no pixels to turn')
        const output = blankTile(image, area)
        const { buffer, byteOffset, byteLength } = output.data
        orient(tile, area, turn, new Uint8Array(buffer, byteOffset, byteLength))
        return output
      },
    }),
    layout: turnedLayout(layout, turn),
    ...(table ? { table } : {}),
    // A second quarter turn puts both map axes back in their original order.
    ...(map && swap ? { map: { ...map, straight: !!map.swapped, swapped: map.straight } } : {}),
  }
}

/** A map with its northern row first, as every picture is drawn. */
export function northFirst(context: Context, step: Step): Step {
  if (!step.southFirst) return step
  const { southFirst: _southFirst, ...rest } = step
  const key = `${step.image.key}/north up`
  return turned(context, rest, key, { swap: false, flipX: false, flipY: true })
}

/**
 * Change an image, and every earlier image of the same pixels with it, so that `outline` can still
 * draw on them.
 */
export function withEarlier(
  context: Context,
  input: Step,
  change: (context: Context, step: Step) => Step,
): Step {
  const made = change(context, input)
  const earlier = new Map<string, Step>()
  for (const [name, image] of context.images) {
    const part = image === input ? undefined : under(context, input, image)
    if (image === input) earlier.set(name, made)
    else if (part) earlier.set(name, change(context, part))
  }
  return { ...made, earlier }
}
