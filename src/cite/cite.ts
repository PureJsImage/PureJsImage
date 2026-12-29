import { cancellable } from '../abort.ts'
import { selection } from '../copies/address.ts'
import { invalidInput } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import { choices } from '../picture.ts'
import type { CropOptions } from '../pipeline.ts'
import { IncrementalSha256 } from '../source-identity.ts'
import { modelSize } from '../view/model-sizes.ts'
import { mostQuestion } from './check.ts'
import { strikeNote } from './crossed.ts'
import type { Asked } from './fits.ts'
import { type Host, identify, type OpenedFile, openFile, readAll } from './host.ts'
import type { SeenPart } from './image.ts'
import { notesOfDrawing, notesOfWords } from './notes.ts'
import { citePage, madeBy, outward, pageTokens, withNotes } from './page.ts'
import { Paper } from './paper.ts'
import { drawCited } from './picture.ts'
import { type Spectral, spectral } from './spectral.ts'
import type {
  Citation,
  CiteAnswer,
  CitedValue,
  CiteOptions,
  PictureChoice,
  PictureOptions,
} from './types.ts'
import { citeValue } from './value.ts'

export const pictureFields = [
  'for',
  'maxEdge',
  'maxTokens',
  'name',
  'companions',
  'limits',
  'signal',
  'fonts',
  'format',
  'words',
  'hiddenWords',
  'tolerantDecoding',
] as const
const numberFields = ['point', 'measure', 'object', 'column'] as const

/** Wrong options fail before the file is read. */
export function checkPicture(options: PictureOptions) {
  modelSize(options)
  const { format } = options
  if (format !== undefined && format !== 'png' && format !== 'jpeg')
    throw invalidInput('Set "format" to "png" or "jpeg".')
}

export function words(value: unknown, name: string) {
  if (value === undefined) return
  if (typeof value !== 'string' || !value.trim() || value.length > mostQuestion)
    throw invalidInput(`Set "${name}" to a text of 1 to ${mostQuestion} letters.`)
  return value
}

export function checkRegion(value: unknown): CropOptions | undefined {
  if (value === undefined) return
  const { x, y, width, height } =
    typeof value === 'object' && value !== null
      ? { x: Number.NaN, y: 0, width: 0, height: 0, ...value }
      : { x: Number.NaN, y: 0, width: 0, height: 0 }
  const good = [x, y, width, height].every(
    (side) => typeof side === 'number' && Number.isFinite(side),
  )
  if (!good || x < 0 || y < 0 || width <= 0 || height <= 0)
    throw invalidInput('Set "region" to { x, y, width, height } in pixels of the picture.')
  return { x, y, width, height }
}

const chosen = (options: CiteOptions): PictureChoice =>
  selection(
    Object.fromEntries(
      choices.flatMap((key) => (options[key] === undefined ? [] : [[key, options[key]]])),
    ),
  )

/** Find a value in a PDF, or name a part of any picture, and keep where it is. */
export const citeWith = (host: Host, options: CiteOptions) =>
  citeUsing(host, options, openFile, spectral)

export const citeUsing = (
  host: Host,
  options: CiteOptions,
  open: typeof openFile,
  readers: Spectral,
): Promise<CiteAnswer> => {
  if (typeof options !== 'object' || options === null || Array.isArray(options))
    throw invalidInput('Pass the options as an object, such as { find: "23.41" }.')
  return cancellable(answer(host, options, open, readers), options.signal)
}

/** One part of a picture, with a number when one was asked for. */
export interface Seen {
  readonly seen: SeenPart
  readonly reason: string
  readonly value?: CitedValue
  /** The plane that a calculation chose. */
  readonly picture?: PictureChoice
  readonly notes?: readonly string[]
}

async function answer(
  host: Host,
  options: CiteOptions,
  open: typeof openFile,
  readers: Spectral,
): Promise<CiteAnswer> {
  const question = await questionOf(options)
  return ask(await open(host, options), question, options, readers)
}

/** Check a question. Wrong options fail here, before a file is read. */
export async function questionOf(options: CiteOptions) {
  checkKeys(
    options,
    [...choices, ...pictureFields, 'region', 'find', 'row', 'heading', 'near', ...numberFields],
    'option',
  )
  checkPicture(options)
  const find = words(options.find, 'find')
  const named =
    options.row === undefined && options.heading === undefined
      ? undefined
      : (await import('./ask.ts')).askedOf(options)
  const near = words(options.near, 'near')
  const region = checkRegion(options.region)
  const own = chosen(options)
  if (find !== undefined && region)
    throw invalidInput('Set "find" or "region", not both. "near" and "page" narrow a search.')
  if (near !== undefined && find === undefined && !named)
    throw invalidInput('"near" helps to choose between places. Set "find" or "row" too.')
  // Most citations are of words, and these need no calculations.
  const asked = numberFields.find((name) => options[name] !== undefined)
  const number = asked ? await import('./number.ts') : undefined
  const recipe = number?.recipeOf(options, own, region)
  const choice = recipe && 'choice' in recipe ? recipe.choice : own
  return { find, named, near, region, number, recipe, choice }
}
export type Question = Awaited<ReturnType<typeof questionOf>>

/** What is known of a file that gets several questions. */
export interface Known {
  readonly identity: Citation['file']
  /** Left out when the file is no PDF. */
  readonly paper?: Paper
}

/** Ask one question about an open file. */
export function askFile(file: OpenedFile, question: Question, options: CiteOptions, known?: Known) {
  return ask(file, question, options, spectral, known)
}

async function ask(
  file: OpenedFile,
  { find, named, near, region, number, recipe, choice }: Question,
  options: CiteOptions,
  readers: Spectral,
  known?: Known,
): Promise<CiteAnswer> {
  if (file.pdf && choice.dataset === undefined && !recipe) {
    const extra = Object.keys(choice).find((key) => key !== 'page')
    if (extra) throw invalidInput(`A PDF page has no "${extra}". Choose a "page" from 1.`)
    const question = { find, named, near, region, page: choice.page }
    if (known?.paper) return citePdf(known.paper, known.identity, file, question, options)
    const { paper, identity } = await openPaper(file, options)
    try {
      return await citePdf(paper, identity, file, question, options)
    } finally {
      paper.close()
    }
  }
  if (find !== undefined || named)
    throw invalidInput(
      `"${named ? 'row' : 'find'}" searches the stored words of PDF pages. ${file.pdf ? 'A figure has none, so set "page" in place of "dataset"' : 'This file has none, so set "region"'}.`,
    )
  if (recipe?.by === 'request' && asksPlaces(recipe.request)) {
    if (recipe.point) throw invalidInput('Set roi for a search by ratio. Leave out point.')
    return (await readers.ratios()).citeRatios(file, recipe.request, options, known)
  }
  const made: Seen | { readonly why: string } =
    number && recipe
      ? await number.citeNumber(file, recipe, options, readers)
      : {
          seen: await (await import('./image.ts')).lookAt(file, choice, region, options),
          reason: 'This is the part that you chose.',
        }
  const nothing = { pagesWithoutWords: [], pagesNotRead: [] }
  if ('why' in made)
    return { found: 'no', reason: made.why, overviewTokens: 0, citations: [], ...nothing }
  const { seen, reason, value, picture = choice, notes = seen.notes } = made
  const citation: Citation = {
    citation: 1,
    file: known?.identity ?? (await identify(file, options.signal)),
    picture,
    size: seen.size,
    regions: [{ role: 'place', ...seen.region, ...(seen.pixels ? { pixels: seen.pixels } : {}) }],
    ...(value && !seen.warning ? { value } : {}),
    ...(seen.range ? { range: seen.range } : {}),
    notes,
    madeBy,
  }
  return {
    found: seen.warning ? 'unclear' : 'yes',
    reason: seen.warning ?? reason,
    picture: seen.picture,
    overviewTokens: seen.overviewTokens,
    citations: [citation],
    ...nothing,
  }
}

interface PdfQuestion {
  readonly find: string | undefined
  readonly named: Asked | undefined
  readonly near: string | undefined
  readonly region: CropOptions | undefined
  readonly page: number | undefined
}

/** `keep` is the number of words that stay in memory for more questions. */
export async function openPaper(file: OpenedFile, options: PictureOptions, keep = 0) {
  const bytes = await readAll(file, options)
  const hash = file.platform.sha256?.() ?? new IncrementalSha256()
  hash.update(bytes)
  const { name } = file
  const identity: Citation['file'] = {
    ...(name ? { name: name.slice(0, 1024) } : {}),
    bytes: bytes.length,
    sha256: hash.digest(),
  }
  return { paper: await Paper.open(bytes, options, keep), identity }
}

async function citePdf(
  paper: Paper,
  identity: Citation['file'],
  file: OpenedFile,
  { find, named, near, region, page }: PdfQuestion,
  options: CiteOptions,
): Promise<CiteAnswer> {
  if (page !== undefined) paper.points(page)
  if (find !== undefined)
    return citeValue(paper, identity, { find, near, page }, file.platform, options)
  if (named) {
    const { citeNamed } = await import('./ask.ts')
    return citeNamed(paper, identity, named, { near, page }, file.platform, options)
  }
  if (page === undefined && paper.count !== 1)
    throw invalidInput(
      `This PDF has ${paper.count} pages. Set "page" from 1, or "find" to a value to look for.`,
    )
  const number = page ?? 1
  const grid = await paper.grid(number)
  if (region && (region.x >= grid.width || region.y >= grid.height))
    throw invalidInput(
      `The part starts at ${region.x}, ${region.y}. Page ${number} has ${grid.width} x ${grid.height} pixels here, as in "text --json".`,
    )
  const place = outward(region ?? { x: 0, y: 0, ...grid }, grid)
  const part = { role: 'place' as const, ...place }
  const notes = await notesOfWords(paper, number, [part])
  const cited = await citePage(
    paper,
    { file: identity, page: number, parts: [part], notes },
    file.platform,
  )
  const { picture, warnings } = await drawCited(
    paper,
    cited,
    file.platform,
    options,
    options.signal,
  )
  const citation = withNotes(cited, await notesOfDrawing(paper, number, [part], warnings))
  const strike = strikeNote(cited.notes)
  return {
    found: strike ? 'unclear' : 'yes',
    reason: strike ?? `This is the part of page ${number} that you chose.`,
    picture,
    overviewTokens: pageTokens(grid, options),
    citations: [citation],
    pagesWithoutWords: [],
    pagesNotRead: [],
  }
}

export const placeFields = [
  'above',
  'below',
  'order',
  'reject',
  'saturation',
  'take',
  'offset',
  'spectra',
] as const

export const asksPlaces = (value: unknown) =>
  typeof value === 'object' && value !== null && placeFields.some((field) => field in value)
