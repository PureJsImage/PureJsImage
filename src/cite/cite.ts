import { cancellable } from '../abort.ts'
import { selection } from '../copies/address.ts'
import { invalidInput } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import { choices } from '../picture.ts'
import type { CropOptions } from '../pipeline.ts'
import { IncrementalSha256 } from '../source-identity.ts'
import { modelSize } from '../view/model-sizes.ts'
import { type Host, identify, type OpenedFile, openFile, readAll } from './host.ts'
import { notesOfDrawing, notesOfWords } from './notes.ts'
import { citePage, madeBy, outward, pageTokens, withNotes } from './page.ts'
import { Paper } from './paper.ts'
import { drawCited } from './picture.ts'
import type { Citation, CiteAnswer, CiteOptions, PictureChoice, PictureOptions } from './types.ts'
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
] as const
const mostWords = 400

/** Wrong options fail before the file is read. */
export function checkPicture(options: PictureOptions) {
  modelSize(options)
  const { format } = options
  if (format !== undefined && format !== 'png' && format !== 'jpeg')
    throw invalidInput('Set "format" to "png" or "jpeg".')
}

function words(value: unknown, name: string) {
  if (value === undefined) return
  if (typeof value !== 'string' || !value.trim() || value.length > mostWords)
    throw invalidInput(`Set "${name}" to a text of 1 to ${mostWords} letters.`)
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
export const citeWith = (host: Host, options: CiteOptions): Promise<CiteAnswer> => {
  if (typeof options !== 'object' || options === null || Array.isArray(options))
    throw invalidInput('Pass the options as an object, such as { find: "23.41" }.')
  return cancellable(answer(host, options), options.signal)
}

async function answer(host: Host, options: CiteOptions): Promise<CiteAnswer> {
  checkKeys(options, [...choices, ...pictureFields, 'region', 'find', 'near'], 'option')
  checkPicture(options)
  const find = words(options.find, 'find')
  const near = words(options.near, 'near')
  const region = checkRegion(options.region)
  const choice = chosen(options)
  if (find !== undefined && region)
    throw invalidInput('Set "find" or "region", not both. "near" and "page" narrow a search.')
  if (near !== undefined && find === undefined)
    throw invalidInput('"near" helps "find" to choose between places. Set "find" too.')
  const file = await openFile(host, options)
  if (file.pdf && choice.dataset === undefined) {
    const extra = Object.keys(choice).find((key) => key !== 'page')
    if (extra) throw invalidInput(`A PDF page has no "${extra}". Choose a "page" from 1.`)
    return citePdf(file, { find, near, region, page: choice.page }, options)
  }
  if (find !== undefined)
    throw invalidInput(
      `"find" searches the stored words of PDF pages. ${file.pdf ? 'A figure has none, so set "page" in place of "dataset"' : 'This file has none, so set "region"'}.`,
    )
  const { lookAt } = await import('./image.ts')
  const seen = await lookAt(file, choice, region, options)
  const citation: Citation = {
    citation: 1,
    file: await identify(file, options.signal),
    picture: choice,
    size: seen.size,
    regions: [{ role: 'place', ...seen.region, ...(seen.pixels ? { pixels: seen.pixels } : {}) }],
    ...(seen.range ? { range: seen.range } : {}),
    notes: seen.notes,
    madeBy,
  }
  return {
    found: 'yes',
    reason: 'This is the part that you chose.',
    picture: seen.picture,
    overviewTokens: seen.overviewTokens,
    citations: [citation],
    pagesWithoutWords: [],
    pagesNotRead: [],
  }
}

interface Question {
  readonly find: string | undefined
  readonly near: string | undefined
  readonly region: CropOptions | undefined
  readonly page: number | undefined
}

export async function openPaper(file: OpenedFile, options: PictureOptions) {
  const bytes = await readAll(file, options)
  const hash = file.platform.sha256?.() ?? new IncrementalSha256()
  hash.update(bytes)
  const { name } = file
  const identity: Citation['file'] = {
    ...(name ? { name: name.slice(0, 1024) } : {}),
    bytes: bytes.length,
    sha256: hash.digest(),
  }
  return { paper: await Paper.open(bytes, options), identity }
}

async function citePdf(
  file: OpenedFile,
  { find, near, region, page }: Question,
  options: CiteOptions,
): Promise<CiteAnswer> {
  const { paper, identity } = await openPaper(file, options)
  try {
    if (page !== undefined) paper.points(page)
    if (find !== undefined)
      return await citeValue(paper, identity, { find, near, page }, file.platform, options)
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
    return {
      found: 'yes',
      reason: `This is the part of page ${number} that you chose.`,
      picture,
      overviewTokens: pageTokens(grid, options),
      citations: [citation],
      pagesWithoutWords: [],
      pagesNotRead: [],
    }
  } finally {
    paper.close()
  }
}
