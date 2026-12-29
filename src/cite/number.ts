import { combineAbortSignals } from '../abort.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { escaped } from '../escaped.ts'
import type { CropOptions } from '../pipeline.ts'
import { quoted } from './choose.ts'
import type { Seen } from './cite.ts'
import { type Again, compareValues, leaves } from './compare-value.ts'
import type { OpenedFile } from './host.ts'
import { lookAt, type SeenPart } from './image.ts'
import { type Recipe, recipeFrom } from './recipe.ts'
import { said, sampleAt, statisticOf, tableNumber } from './samples.ts'
import type { Spectral } from './spectral.ts'
import type { Citation, CitedValue, CiteOptions, PictureChoice, PictureOptions } from './types.ts'

export { recipeOf } from './recipe.ts'

/** A calculation from a citation must end soon, whoever wrote it. */
const mostSeconds = 60
const mostMessage = 300
/** Pixels on each side of a point, so that a reader sees where it is. */
const around = 32

interface Calculated {
  readonly found: { readonly value: CitedValue } | { readonly why: string }
  readonly choice: PictureChoice
  /** The whole picture when it is left out. */
  readonly region?: CropOptions
  readonly notes: readonly string[]
}

async function calculate(
  file: OpenedFile,
  recipe: Recipe,
  options: Pick<PictureOptions, 'limits' | 'signal'>,
  region: CropOptions | undefined,
  readers: Spectral,
): Promise<Calculated> {
  if (recipe.by === 'request') {
    const { measureRequest } = await readers.measurements()
    return measureRequest(file, recipe.request, recipe.point, options)
  }
  const { choice } = recipe
  if (recipe.by === 'program') {
    const { notes, region, ...found } = await tableNumber(file, choice, recipe, options)
    return { found, choice, notes, ...(region ? { region } : {}) }
  }
  if (!region) throw invalidInput('This calculation needs a region.')
  if (recipe.by === 'sample')
    return { found: await sampleAt(file, choice, region, options), choice, region, notes: [] }
  const { notes, ...found } = await statisticOf(file, choice, recipe.kind, region, options)
  return { found, choice, region, notes }
}

/** One pixel says nothing to a reader, so the picture shows what is around it. */
export async function look(
  file: OpenedFile,
  choice: PictureChoice,
  region: CropOptions | undefined,
  options: PictureOptions,
  range?: Citation['range'],
): Promise<SeenPart> {
  if (region?.width !== 1 || region.height !== 1)
    return lookAt(file, choice, region, options, range)
  const seen = await lookAt(file, choice, region, options, range)
  const [left, top] = [Math.max(0, region.x - around), Math.max(0, region.y - around)]
  const near = {
    x: left,
    y: top,
    width: region.x + around - left,
    height: region.y + around - top,
  }
  const { picture, region: part } = await lookAt(file, choice, near, options, seen.range)
  const { x, y } = picture.fromFile(region.x, region.y) ?? { x: 0, y: 0 }
  const width = Math.max(1, Math.round(picture.width / part.width))
  const height = Math.max(1, Math.round(picture.height / part.height))
  return {
    ...seen,
    picture: Object.freeze({
      ...picture,
      place: {
        x: Math.max(0, x - Math.floor(width / 2)),
        y: Math.max(0, y - Math.floor(height / 2)),
        width,
        height,
      },
    }),
  }
}

const what: Readonly<Record<CitedValue['kind'], string>> = {
  sample: 'The sample',
  mean: 'The mean',
  minimum: 'The minimum',
  maximum: 'The maximum',
  'peak-ratio': 'The mean peak ratio',
  ndvi: 'The mean NDVI',
  table: 'The number',
  words: 'The number',
}

function sentence(value: CitedValue) {
  if (value.kind === 'table') {
    const { column, object, rows } = value
    if (column === undefined) return `The table has ${rows} rows.`
    return `${quoted(column)}${object === undefined ? '' : ` of object ${object}`} is ${said(value)}.`
  }
  const { valid, missing } = 'samples' in value ? value.samples : { valid: 1, missing: 0 }
  const all = valid + missing
  if (all === 1)
    return `${what[value.kind].replace(/mean (?=\S)/u, '')} at this pixel is ${said(value)}.`
  return `${what[value.kind]} of this part is ${said(value)}, from ${valid} of ${all} pixels.`
}

/** The number of a citation, with the part that it is about. */
export async function citeNumber(
  file: OpenedFile,
  recipe: Recipe,
  options: CiteOptions,
  readers: Spectral,
): Promise<Seen | { readonly why: string }> {
  if (file.pdf && 'choice' in recipe && recipe.choice.dataset === undefined)
    throw invalidInput(
      'A PDF page has no measured samples. Set "find" to words of it, or "dataset" to one of its figures.',
    )
  // These name a part themselves, and its size is known only after the picture is open.
  const early =
    recipe.by === 'sample'
      ? await look(file, recipe.choice, { ...recipe.point, width: 1, height: 1 }, options)
      : recipe.by === 'statistic'
        ? await look(file, recipe.choice, recipe.region, options)
        : undefined
  if (early?.warning) return { seen: early, reason: early.warning }
  const { found, choice, region, notes } = await calculate(
    file,
    recipe,
    options,
    early?.region,
    readers,
  )
  if ('why' in found) return { why: found.why }
  const seen = early ?? (await look(file, choice, region, options))
  const { value } = found
  return {
    picture: choice,
    seen,
    value,
    notes: [...withoutMore(seen, value), ...notes],
    reason: sentence(value),
  }
}

/** A measurement has the hash of every file that it reads, so nothing is left to say about them. */
const withoutMore = ({ notes, more }: SeenPart, value: CitedValue) =>
  'request' in value ? notes.filter((note) => note !== more) : notes

const placed = ({ x, y, width, height }: CropOptions) => `${width} x ${height} pixels at ${x}, ${y}`

const sameJson = (a: unknown, b: unknown) =>
  JSON.stringify([...leaves(a)].sort()) === JSON.stringify([...leaves(b)].sort())

/** Calculate the number of a citation from this file, and compare everything that belongs to it. */
export async function calculateAgain(
  file: OpenedFile,
  { picture, regions: [place], size }: Citation,
  then: CitedValue,
  { limits, signal }: Pick<PictureOptions, 'limits' | 'signal'>,
  readers: Spectral,
): Promise<Again> {
  const unsure = (doubt: string): Again => ({ wrong: [], doubts: [doubt] })
  if (!place) return unsure('The citation has no place.')
  const recipe = recipeFrom(then, picture, place)
  if (typeof recipe === 'string') return unsure(recipe)
  const clock = AbortSignal.timeout(1000 * mostSeconds)
  let now: Calculated
  try {
    now = await calculate(
      file,
      recipe,
      { ...(limits ? { limits } : {}), signal: combineAbortSignals(clock, signal) },
      place,
      readers,
    )
  } catch (error) {
    signal?.throwIfAborted()
    if (clock.aborted)
      return unsure(`The calculation of "value" takes longer than ${mostSeconds} seconds.`)
    if (!(error instanceof ImageError)) throw error
    // The message can have words of the citation, so it stands in quotes that these cannot end.
    const message = escaped(JSON.stringify(error.message.slice(0, mostMessage)))
    return unsure(`"value" could not be calculated again: ${message}.`)
  }
  const { found, choice, notes, region = { x: 0, y: 0, ...size } } = now
  if ('why' in found) return { wrong: [`"value" is not there. ${found.why}`], doubts: [] }
  const { value } = found
  const { wrong, doubts } = compareValues(then, value)
  return {
    value,
    notes,
    wrong,
    doubts: [
      ...doubts,
      ...(sameJson(choice, picture)
        ? []
        : [
            `"picture" is ${JSON.stringify(picture)} in the citation, and the calculation reads ${JSON.stringify(choice)}.`,
          ]),
      ...(placed(place) === placed(region)
        ? []
        : [
            `The place in "regions" is ${placed(place)} in the citation, and the calculation is about ${placed(region)}.`,
          ]),
    ],
  }
}
