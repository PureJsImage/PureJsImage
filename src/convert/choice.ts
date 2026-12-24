import { type AbortOptions, throwIfAborted } from '../abort.ts'
import { ImageError, invalidInput, unsupportedFormat } from '../errors.ts'
import type { GeoRasterDatasetSummary } from '../geo/readers/index.ts'
import { rowsByColumns, xyAxes } from '../inspect/describe-dataset.ts'
import { pageMessage } from '../inspect/geometry.ts'
import type { Session } from '../inspect/inspect.ts'
import {
  type Axis,
  axesOf,
  colorAxis,
  isChannel,
  isFlat,
  isFrame,
  type Plane,
  planesOf,
} from '../inspect/planes.ts'
import { namedDataset, selectedDataset } from '../inspect/selection.ts'
import { holdsPlanes } from '../programs/planes.ts'
import type { Change } from '../programs/types.ts'
import type { NormalizedScientificDatasetDescriptor as Descriptor } from '../scientific/dataset.ts'
import { mainDatasetIndex, type ScientificDatasetSummary } from '../scientific/reader.ts'
import { ChoiceError } from './choice-error.ts'
import { omeAxes } from './ome-axes.ts'
import { type ConvertRecipe, isPictureFormat } from './recipe.ts'
import { change, count, framesChange, listed } from './report.ts'

interface Listed {
  readonly index: number
  readonly name?: string
  readonly descriptor: Descriptor
  readonly axes: readonly Axis[]
  /** Best first. Only the X/Y plane when there is one. */
  readonly planes: readonly Plane[]
}

const maximumListed = 64
/** Images and lines that the message names. `choices` has every image. */
const maximumNamed = 6
/** Colors, or one value for each pixel. Both can have an opacity. */
const isPicture = ({ components }: Descriptor) =>
  /^(?:red,green,blue|[^,]+)(?:,alpha)?$/u.test(components.map(({ kind }) => kind).join())
/** The axes that `frame` stands for. */
const isTime = (item: Axis) => isFrame(item) || item.axis.kind === 'time'

const indices = (length: number) =>
  length > 5
    ? `0 to ${length - 1}`
    : listed(Array.from({ length }, (_, i) => String(i))).replace(' and ', ' or ')

/** What the reader lists, before the dataset is opened. */
type Entry = Pick<GeoRasterDatasetSummary | ScientificDatasetSummary, 'descriptor' | 'name'>

/** Two axes with more than one position. The coordinates of a map are lines beside its image. */
function holdsImage({ descriptor }: Entry) {
  const shape =
    'shape' in descriptor ? descriptor.shape : descriptor.axes.map((axis) => axis.length)
  return shape.filter((length) => length > 1).length > 1
}

const nameOf = ({ name }: Entry) => name?.replace(/^\//u, '')

/** The unit of the values, when each pixel has one value. The unit 1 says nothing. */
function unitOf({ components: [first, ...more] }: Descriptor) {
  const unit = first?.unit ?? first?.conversion?.unit
  return more.length || unit === '1' ? undefined : unit
}

/** A measurement, and not a count, a flag or a position. */
const isMeasured = ({ descriptor }: Listed) =>
  !/^(?:|dn|counts?|percent|%|pixels?|degrees?_?(?:north|east|n|e))$/iu.test(
    unitOf(descriptor) ?? '',
  )

/** `0 (CMI, 2,500 x 1,500, K) or 1 (DQF, 2,500 x 1,500)`. */
function answers(images: readonly Listed[], total: number) {
  const named = images.map(({ index, name, planes: [best], descriptor }) => {
    const about = [name, best?.size.map(count).join(' x '), unitOf(descriptor)]
    const text = about.filter((part) => part).join(', ')
    return `${index}${text ? ` (${text})` : ''}`
  })
  const more = total - maximumNamed
  const last = more > 0 ? `one of ${count(more)} more in "choices"` : named.pop()
  return [named.slice(0, maximumNamed).join(', '), last].filter((part) => part).join(' or ')
}

/** Which images there are, and what else the file holds. */
function datasetQuestion(images: readonly Listed[], total: number, others: readonly Entry[]) {
  const names = others.flatMap((entry) => nameOf(entry) ?? [])
  const more = names.length - maximumNamed
  const first = names.slice(0, maximumNamed)
  const failed = Math.min(total, maximumListed) - images.length
  const lines = more > 0 ? [...first, `${count(more)} more`] : first
  return [
    `This file has ${count(total)} images. Set "dataset" to ${answers(images, total)}.`,
    ...(failed > 0 ? [`${count(failed)} of them cannot be read.`] : []),
    ...(others.length
      ? [
          `${others.length === 1 ? 'Another dataset holds' : `${count(others.length)} other datasets hold`} one line or one value${lines.length ? `: ${listed(lines)}` : ''}.`,
        ]
      : []),
  ].join(' ')
}

// A reader can leave out an image that it cannot decode, so this does not say that there is none.
const nothingListed = () =>
  unsupportedFormat(
    'This file opens, but its reader lists no image. The pixels may be stored in a form that is not supported.',
  )

async function load(
  session: Session,
  index: number,
  recipe: ConvertRecipe,
  options: AbortOptions,
  name?: string,
) {
  const { descriptor } = await selectedDataset(session, { ...options, dataset: index })
  const axes = axesOf(descriptor)
  return {
    index,
    ...(name ? { name } : {}),
    descriptor,
    axes,
    planes: planesOf(descriptor, axes, index, !!recipe.axes, recipe.at),
  }
}

/** Check the indices that the recipe gives, and list the axes that still need one. */
function openAxes(recipe: ConvertRecipe, { axes }: Listed, plane: Plane) {
  const others = axes.filter(({ key }) => !plane.axes.includes(key))
  const { at = {}, channel, frame } = recipe
  for (const key of Object.keys(at))
    if (!others.some((item) => item.key === key))
      throw invalidInput(
        `Unknown axis "${key}" in "at". ${
          others.length
            ? `This image has ${listed(others.map((item) => item.key))}.`
            : 'This image has no other axes.'
        }`,
      )
  const given = (
    field: string,
    value: number | string | undefined,
    matches: (item: Axis) => boolean,
  ) => {
    if (value === undefined) return
    const [axis, ...more] = others.filter((item) => matches(item) && at[item.key] === undefined)
    if (!axis || more.length)
      throw invalidInput(`This image has no single ${field} axis. Use "at" instead of "${field}".`)
    if (typeof value === 'number' && value >= axis.axis.length)
      throw invalidInput(`"${field}" is ${value}. Use ${indices(axis.axis.length)}.`)
    return axis
  }
  const fixed = [given('channel', channel, isChannel), given('frame', frame, isTime)]
  for (const { key, axis } of others) {
    const index = at[key]
    if (index !== undefined && index !== 'all' && index >= axis.length)
      throw invalidInput(`"at.${key}" is ${index}. Use ${indices(axis.length)}.`)
  }
  const free = ({ key }: Axis) => at[key] === undefined
  const long = others.filter((item) => item.axis.length > 1 && !fixed.includes(item))
  if (!holdsPlanes(recipe) || recipe.kind) return { others, open: long.filter(free), all: [] }
  // An OME file holds every plane that nobody chose, along the axes that it knows.
  const { named, rest } = omeAxes(long.filter((item) => free(item) || at[item.key] === 'all'))
  return { others, open: rest.filter(free), all: named.map(({ key }) => key) }
}

/** The recipe with every open choice filled in. */
function complete(recipe: ConvertRecipe, image: Listed, plane: Plane, many: boolean) {
  const { choose, ...rest } = recipe
  const { others, open, all } = openAxes(recipe, image, plane)
  const at: Record<string, number | 'all'> = { ...recipe.at }
  for (const key of all) at[key] = 'all'
  const color = open.find((item) => item === colorsOf(recipe, image, plane))
  let { channel, frame } = recipe
  for (const item of open) {
    const value = plane.at[item.key] ?? 0
    if (item === color) at[item.key] = 'all'
    else if (isChannel(item) && others.filter(isChannel).length === 1) channel = value
    else if (isFrame(item) && others.filter(isTime).length === 1) frame = value
    else at[item.key] = value
  }
  const [x, y] = xyAxes(image.descriptor) ?? []
  const usual = image.axes.filter(({ axis }) => axis.id === x || axis.id === y)
  const { components } = image.descriptor
  // A file of numbers has room for all of them.
  const component =
    components.length > 1 && !isPicture(image.descriptor) && !holdsSamples(recipe)
      ? 0
      : recipe.component
  const result: ConvertRecipe = {
    ...rest,
    ...(many ? { dataset: plane.dataset } : {}),
    ...(recipe.axes || usual.length !== 2 ? { axes: plane.axes } : {}),
    ...(Object.keys(at).length ? { at } : {}),
    ...(color ? { kind: 'color' as const } : {}),
    ...(channel === undefined ? {} : { channel }),
    ...(frame === undefined ? {} : { frame }),
    ...(component === undefined ? {} : { component: recipe.component ?? component }),
  }
  return result
}

/** The axis whose positions a picture shows as colors, unless the recipe says otherwise. */
const colorsOf = (recipe: ConvertRecipe, { descriptor, axes }: Listed, plane: Plane) =>
  holdsSamples(recipe) || recipe.kind || recipe.component !== undefined
    ? undefined
    : colorAxis(descriptor, axes, plane)

const holdsSamples = ({ format }: ConvertRecipe) => format !== undefined && !isPictureFormat(format)

/** The first choice that the recipe leaves open, with all its answers. */
function question(
  recipe: ConvertRecipe,
  image: Listed,
  plane: Plane,
): ConstructorParameters<typeof ChoiceError> | undefined {
  const { descriptor, planes, axes } = image
  const color = colorAxis(descriptor, axes, plane)
  const colors =
    color && recipe.at?.[color.key] === undefined
      ? ` If "${color.key}" holds the colors, set "at.${color.key}" to "all" and "kind" to "color".`
      : ''
  // With two axes, every pair shows the same image. The rows of the file run across.
  if (!recipe.axes && !xyAxes(descriptor) && planes.length > 1 && !isFlat(axes, recipe.at))
    return [
      'CHOOSE_PLANE',
      `Several pairs of axes can be shown. Set "axes" to the ones that run across and down, such as ${JSON.stringify(plane.axes)}.${colors}`,
      planes.slice(0, maximumListed).map(({ axes, size }) => ({ axes, size })),
    ]
  const open = openAxes(recipe, image, plane).open.filter((item) => !isFrame(item))
  if (open.length)
    return [
      'CHOOSE_PLANE',
      `This image has more than one plane. Set ${listed(
        open.map(({ key, axis }) => `"at.${key}" to ${indices(axis.length)}`),
      )}.${colors}`,
      open.map(({ key, axis }) => ({ axis: key, length: axis.length })),
    ]
  const { components } = descriptor
  if (
    recipe.component === undefined &&
    components.length > 1 &&
    !isPicture(descriptor) &&
    !holdsSamples(recipe)
  )
    return [
      'CHOOSE_COMPONENT',
      `Each pixel holds ${components.length} values that are not colors. Set "component" to ${indices(components.length)}.`,
      components.slice(0, maximumListed).map(({ kind }, component) => ({ component, kind })),
    ]
  return undefined
}

function droppedParts(total: number, recipe: ConvertRecipe, image: Listed, plane: Plane) {
  const { others } = openAxes(recipe, image, plane)
  const long = others.filter(({ key, axis }) => axis.length > 1 && recipe.at?.[key] !== 'all')
  const frames = long.filter(isFrame)
  const planes = long.filter((item) => !isFrame(item))
  const changes: Change[] = []
  if (total > 1)
    changes.push(
      change(
        'DATASETS_DROPPED',
        `The file has ${count(total)} images. The output holds image ${plane.dataset}.`,
      ),
    )
  if (planes.length)
    changes.push(
      change(
        'PLANES_DROPPED',
        `The image has ${listed(planes.map(({ key, axis }) => `${count(axis.length)} steps along ${key}`))}. The output holds one plane.`,
      ),
    )
  for (const { key, axis } of frames)
    changes.push(framesChange(axis.length, recipe.frame ?? Number(recipe.at?.[key] ?? 0)))
  return changes
}

/**
 * Settle which plane of the file the recipe means, from the headers. A slide gives its scan and an
 * animation its first frame. Every other open choice is an error that lists the answers, unless the
 * recipe asks for the suggested one.
 */
export async function chooseImage(
  session: Session,
  recipe: ConvertRecipe,
  options: AbortOptions,
): Promise<{
  readonly recipe: ConvertRecipe
  readonly changes: readonly Change[]
  /** What was decided about the axes. */
  readonly note?: string
}> {
  const { opened } = session
  if (opened.kind === 'native' && opened.pdf) {
    const { choose: _choose, ...rest } = recipe
    return { recipe: rest, changes: [] }
  }
  if (recipe.page !== undefined) throw invalidInput(pageMessage)
  const document = opened.kind === 'native' ? opened.document : await opened.native?.open()
  if (!document) {
    const { choose, ...rest } = recipe
    return { recipe: rest, changes: [] }
  }
  const total = document.datasets.length
  if (!total) throw nothingListed()
  if (recipe.dataset !== undefined && recipe.dataset >= total)
    throw invalidInput(
      total === 1
        ? 'This file has one image. Set "dataset" to 0 or leave it out.'
        : `"dataset" is ${recipe.dataset}. This file has ${total} images. Use ${indices(total)}.`,
    )
  // A slide has a scan next to pictures of its label and of the whole glass.
  let dataset =
    recipe.dataset ?? namedDataset(session, recipe) ?? mainDatasetIndex(document.datasets)
  const held = document.datasets.flatMap((entry, index) => (holdsImage(entry) ? [index] : []))
  const all = held.length ? held : document.datasets.map((_, index) => index)
  const pictures = all.length
  let images: Listed[] = []
  if (dataset !== undefined) images.push(await load(session, dataset, recipe, options))
  else
    for (const index of all.slice(0, maximumListed)) {
      throwIfAborted(options.signal)
      const entry = document.datasets[index]
      try {
        images.push(await load(session, index, recipe, options, entry && nameOf(entry)))
      } catch {
        // One damaged image does not hide the others.
        throwIfAborted(options.signal)
      }
    }
  let image: Listed | undefined
  let plane: Plane | undefined
  const beside = (index: number) => {
    const entry = document.datasets[index]
    return entry !== undefined && 'role' in entry && (entry.role ?? 'main') !== 'main'
  }
  const alone = images.every(({ index }) => beside(index))
  if (dataset === undefined && images.length === pictures) {
    // Lines of values, such as the coordinates of a map, often lie next to the only image.
    const flat = images.filter(
      ({ index, planes: [best] }) => !beside(index) && best && Math.min(...best.size) > 1,
    )
    if (flat.length === 1) {
      dataset = flat[0]?.index
      images = flat
    }
  }
  for (const item of images) {
    // Nobody wants the label or the thumbnail of a file that also has a picture.
    if (dataset === undefined && !alone && beside(item.index)) continue
    const { axes } = recipe
    const [best] = axes
      ? item.planes.filter((p) => p.axes[0] === axes[0] && p.axes[1] === axes[1])
      : item.planes
    if (best && (!plane || best.score > plane.score)) {
      image = item
      plane = best
    }
  }
  // Next to an image of the same size that is only a flag or a count, a measurement is meant.
  if (dataset === undefined && image && plane && !isMeasured(image)) {
    const { size } = plane
    const measured = images.find(
      (item) => isMeasured(item) && item.planes[0]?.size.join() === size.join(),
    )
    if (measured?.planes[0] && !recipe.axes) {
      image = measured
      plane = measured.planes[0]
    }
  }
  if (!image || !plane) {
    const [first] = images
    if (recipe.axes && first?.planes.length)
      throw invalidInput(
        `"axes" ${JSON.stringify(recipe.axes)} is not a plane of this image. Its axes are ${listed(first.axes.map(({ key }) => key))}.`,
      )
    const long = first?.axes.filter(({ axis }) => axis.length > 1).length ?? 0
    throw long < 2
      ? new ImageError(
          'NOT_AN_IMAGE',
          'This file holds single values or one line of values, not an image.',
        )
      : nothingListed()
  }
  const asked: ConstructorParameters<typeof ChoiceError> | undefined =
    dataset === undefined
      ? [
          'CHOOSE_DATASET',
          datasetQuestion(
            images,
            pictures,
            held.length ? document.datasets.filter((entry) => !holdsImage(entry)) : [],
          ),
          images.map(({ index, name, descriptor, axes, planes: [best] }) => {
            const unit = unitOf(descriptor)
            return {
              dataset: index,
              ...(name ? { name } : {}),
              ...(best ? { size: best.size } : {}),
              axes: Object.fromEntries(
                axes
                  .filter(({ key, axis }) => axis.length > 1 && !best?.axes.includes(key))
                  .map(({ key, axis }) => [key, axis.length]),
              ),
              ...(unit ? { unit } : {}),
            }
          }),
        ]
      : question(recipe, image, plane)
  const finished = complete(recipe, image, plane, total > 1)
  if (asked && recipe.choose !== 'suggested') {
    const [code, message, choices] = asked
    throw new ChoiceError(code, message, choices, finished)
  }
  const { components } = image.descriptor
  if (finished.component !== undefined && finished.component >= components.length)
    throw invalidInput(`"component" is ${finished.component}. Use ${indices(components.length)}.`)
  const changes = droppedParts(pictures, finished, image, plane)
  if (asked) {
    const { dataset, axes, at = {}, channel, component } = finished
    const used = Object.entries({ dataset, ...at, channel, component }).flatMap(([key, value]) =>
      value === undefined ? [] : [`${key} ${value}`],
    )
    changes.unshift(
      change(
        asked[0] === 'CHOOSE_DATASET' ? 'DATASETS_DROPPED' : 'PLANES_DROPPED',
        `Nothing was chosen, so the suggested image was used: ${listed([...(axes ? [`axes ${axes.join(' and ')}`] : []), ...used])}.`,
      ),
    )
  }
  const found =
    !recipe.axes && !xyAxes(image.descriptor) && isFlat(image.axes, recipe.at)
      ? { note: rowsByColumns(plane.axes) }
      : {}
  return { recipe: finished, changes, ...found }
}
