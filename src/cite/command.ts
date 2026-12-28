import { commandArguments, onceEach } from '../cli/arguments.ts'
import type { CommandHost } from '../cli/host.ts'
import { pictureFormat, writePicture } from '../cli/picture.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { indexArgument, planeOptions, regionArgument, toleranceArgument } from '../inspect/flags.ts'
import { quoted } from '../inspect/pdf-hint.ts'
import { citeWith } from './cite.ts'
import { openFile, readAll } from './host.ts'
import { reopenWith } from './open.ts'
import type {
  Citation,
  CitedPicture,
  CitedValue,
  CiteOptions,
  PictureOptions,
  ReopenedCitation,
} from './types.ts'

const string = { type: 'string' } as const
const shared = {
  for: string,
  'max-tokens': string,
  'max-edge': string,
  fonts: string,
  words: string,
  'hidden-words': string,
  'tolerant-decoding': string,
  limits: string,
  output: string,
  overwrite: { type: 'boolean' },
} as const
const choosing = {
  example: { type: 'boolean' },
  find: string,
  row: { type: 'string', multiple: true },
  heading: { type: 'string', multiple: true },
  near: string,
  region: string,
  point: string,
  measure: string,
  object: string,
  column: string,
  page: string,
  dataset: string,
  axes: string,
  at: { type: 'string', multiple: true },
  channel: string,
  frame: string,
  component: string,
  stored: { type: 'boolean' },
} as const
const mostCitations = 64
const mostFile = 2 ** 24

const measured = ['mean', 'minimum', 'maximum'] as const
const meant: Readonly<Record<string, string>> = {
  zoom: '--region',
  request: '--measure REQUEST.json',
  program: '--measure PROGRAM.json',
  mean: '--measure mean',
  minimum: '--measure minimum',
  maximum: '--measure maximum',
}

const argumentsOf = (args: readonly string[]) =>
  commandArguments('cite', args, { ...choosing, ...shared }, undefined, (name) =>
    Object.hasOwn(meant, name) ? `Did you mean ${meant[name]}?` : undefined,
  )
type Values = ReturnType<typeof argumentsOf>['values']

/** Words of a question in a file name. */
const slug = (text: string) =>
  (text.match(/[\p{L}\p{N}]+(?:\.[\p{L}\p{N}]+)*/gu) ?? []).join('-').slice(0, 40)

/** `report-cite-p5-23.4-fan-a`: the same question always gives the same name. */
function stemOf(file: string, values: Values) {
  const stem = file.replace(/\.[a-z0-9]{1,8}$/iu, '').replace(/[^\p{L}\p{N}._-]+/gu, '-')
  const { page, dataset, at = [], channel, frame, component, find, near, region } = values
  const { point, measure, object, column, row = [], heading = [] } = values
  const recipe = measure
    ?.replace(/\.json$/iu, '')
    .split(/[\\/]/u)
    .at(-1)
  return [
    stem.slice(0, 100) || 'image',
    'cite',
    ...(page ? [`p${page}`] : []),
    ...(dataset ? [`d${dataset}`] : []),
    ...at.map((text) => text.replace('=', '')),
    ...(channel ? [`c${slug(channel)}`] : []),
    ...(frame ? [`f${frame}`] : []),
    ...(component ? [`v${component}`] : []),
    ...[...(find ? [find] : []), ...row, ...heading].map(slug),
    ...(near ? [slug(near)] : []),
    ...(region ? [region.replaceAll(',', '-')] : []),
    ...(point ? [point.replaceAll(',', '-')] : []),
    ...(recipe ? [slug(recipe)] : []),
    ...(object ? [`o${slug(object)}`] : []),
    ...(column ? [slug(column)] : []),
    ...(values['max-tokens'] ? [`t${values['max-tokens']}`] : []),
  ].join('-')
}

async function pictureOptions<File>(
  host: CommandHost<File>,
  values: Values,
  name: string,
): Promise<PictureOptions> {
  const { for: model } = values
  const [edge, tokens] = [values['max-edge'], values['max-tokens']]
  const tolerance = values['tolerant-decoding']
  return {
    name,
    ...(model === undefined ? {} : { for: model }),
    ...(edge === undefined ? {} : { maxEdge: indexArgument(edge, '--max-edge') }),
    ...(tokens === undefined ? {} : { maxTokens: indexArgument(tokens, '--max-tokens') }),
    ...(values.output === undefined ? {} : { format: pictureFormat(values.output) }),
    ...(tolerance === undefined ? {} : { tolerantDecoding: toleranceArgument(tolerance) }),
    ...(await host.fonts(values.fonts)),
    ...(await host.words(values.words, values['hidden-words'])),
  }
}

/** The library names its options. Show them as flags, but leave words of the file alone. */
const asFlags = (message: string, scanHint: string) =>
  message
    .replace(/, or set "words" to read it\./gu, `. ${scanHint}`)
    .replace(
      /\b([Ss]et|and|to|or|out) "(find|row|heading|near|page|region|dataset|limits|words|point|measure|object|column)"(?= to |[ ,.])/gu,
      '$1 --$2',
    )
    .replaceAll('with "near" or "page"', 'with --near or --page')

/** A number without the way to calculate it, which is in the citation. */
function shortly(value: CitedValue) {
  const { kind, value: number, unit } = value
  const samples = 'samples' in value ? value.samples : undefined
  return {
    kind,
    value: number,
    ...(unit === undefined ? {} : { unit }),
    ...(samples ? { valid: samples.valid, missing: samples.missing } : {}),
    ...(value.kind === 'table'
      ? { column: value.column, object: value.object, rows: value.rows }
      : {}),
  }
}

/** One name is stored as it is in JavaScript, without a list around it. */
const onlyOf = (names: readonly string[]) => (names.length === 1 ? (names[0] ?? '') : names)

/** What a reader needs of a citation. The hashes are in its file. */
function placeOf({ picture, regions, value, notes }: Citation, scanHint: string) {
  const textOf = (role: string) =>
    regions.flatMap((part) => (part.role === role && part.text ? [part.text] : []))
  const [place] = regions
  const [text, label, headings, context, title] = [
    textOf('place').join(' '),
    textOf('label').join(' '),
    textOf('heading'),
    textOf('context').join(' '),
    textOf('title').join(' '),
  ]
  return {
    ...picture,
    ...(value ? { value: shortly(value) } : {}),
    ...(text ? { text } : {}),
    ...(label ? { row: label } : {}),
    ...(headings.length ? { headings } : {}),
    ...(context ? { group: context } : {}),
    ...(title ? { title } : {}),
    ...(place
      ? { region: { x: place.x, y: place.y, width: place.width, height: place.height } }
      : {}),
    ...(notes.length ? { notes: notes.map((note) => asFlags(note, scanHint)) } : {}),
  }
}

const facts = (name: string, picture: CitedPicture) => ({
  picture: name,
  pictureSize: { width: picture.width, height: picture.height },
  tokens: picture.tokens,
  shows: picture.shows,
  placeInPicture: picture.place,
})

/** `purejsimage cite`, with messages that name the flags. */
export async function citeWithFlags<File>(
  host: CommandHost<File>,
  args: readonly string[],
  signal: AbortSignal,
) {
  try {
    return await run(host, args, signal)
  } catch (error) {
    if (!(error instanceof ImageError) || error.constructor !== ImageError) throw error
    const flags = { maxTokens: 'max-tokens', maxEdge: 'max-edge', format: 'output' }
    const message = Object.entries(flags).reduce(
      (text, [name, flag]) => text.replaceAll(`"${name}"`, `--${flag}`),
      error.message.replace(
        /"(find|row|heading|near|for|words|channel|component|frame|stored|point|measure|object|column)"/gu,
        '--$1',
      ),
    )
    throw new ImageError(error.code, message)
  }
}

/** `purejsimage cite FILE --find TEXT`, or `cite CITATION.json FILE` to look again. */
async function run<File>(host: CommandHost<File>, args: readonly string[], signal: AbortSignal) {
  const { positionals, tokens, values } = argumentsOf(args)
  const given = onceEach(tokens, ['at', 'row', 'heading'])
  const [first, second, ...more] = positionals
  if (!first || more.length)
    throw invalidInput(
      'Use purejsimage cite FILE --find TEXT, or purejsimage cite CITATION.json FILE.',
    )
  if (second !== undefined) {
    if (values.output) host = await host.protect([values.output], [first, second, values.limits])
    const wrong = Object.keys(choosing).find((name) => given.has(name))
    if (wrong)
      throw invalidInput(
        `A citation says already where to look. Leave out --${wrong}, or name one file.`,
      )
    const swapped = !/\.json$/iu.test(first) && /\.json$/iu.test(second)
    return swapped
      ? check(host, second, first, values, signal)
      : check(host, first, second, values, signal)
  }
  const { find, row, heading, near, region, point, measure, object, column } = values
  const { component, stored } = values
  const asked = [find, row, heading, region, point, measure].some((value) => value !== undefined)
  if (/\.json$/iu.test(first) && !asked)
    throw invalidInput(`Name the document too: purejsimage cite ${quoted(first)} FILE.`)
  if (!asked)
    throw invalidInput(
      'Give --find TEXT to look for words in a PDF, --row NAME and --heading NAME for a value that you do not know, --region X,Y,WIDTH,HEIGHT for a part, or --point X,Y or --measure for a number.',
    )
  const name = host.nameOf(first)
  const stem = stemOf(name, values)
  const outputs = values.output ? [values.output] : [`${stem}.png`, `${stem}.jpg`]
  const saved = values.output?.replace(/\.[a-z]+$/iu, '.json') ?? `${stem}.json`
  host = await host.protect(
    [...outputs, saved],
    [first, values.limits, measure?.toLowerCase().endsWith('.json') ? measure : undefined],
  )
  const {
    level: _level,
    reader: _reader,
    region: _region,
    kind: _kind,
    ...choice
  } = planeOptions(values, signal, await host.limits(values.limits, signal))
  const options: CiteOptions = {
    ...choice,
    ...(await pictureOptions(host, values, name)),
    ...(find === undefined ? {} : { find }),
    ...(row === undefined ? {} : { row: onlyOf(row) }),
    ...(heading === undefined ? {} : { heading: onlyOf(heading) }),
    ...(near === undefined ? {} : { near }),
    ...(region === undefined ? {} : { region: regionArgument(region) }),
    ...(component === undefined ? {} : { component: indexArgument(component, '--component') }),
    ...(stored ? { stored } : {}),
    ...(point === undefined ? {} : { point: pointArgument(point) }),
    ...(measure === undefined ? {} : { measure: await measureArgument(host, measure, signal) }),
    ...(object === undefined ? {} : { object: indexArgument(object, '--object') }),
    ...(column === undefined ? {} : { column }),
  }
  const answer = await citeWith(host.viewed(await host.open(first, signal)), options)
  if (answer.places) {
    const { ratioOutput } = await import('./ratio-output.ts')
    const prefix = values.output?.replace(/\.[^.]+$/u, '') ?? stem
    return ratioOutput(
      host,
      answer,
      values.example ? undefined : `${prefix}-`,
      signal,
      values.example,
    )
  }
  if (values.example) throw invalidInput('Use --example only for a peak ratio with above or below.')
  const { found, reason, picture, overviewTokens, citations, pagesWithoutWords, pagesNotRead } =
    answer
  const result = {
    schemaVersion: 1,
    found,
    reason: asFlags(reason, host.scanHint),
    ...(pagesWithoutWords.length ? { pagesWithoutWords } : {}),
    ...(pagesNotRead.length ? { pagesNotRead } : {}),
  }
  if (!picture) return result
  const ending = picture.mimeType === 'image/png' ? 'png' : 'jpg'
  const output = values.output ?? `${stem}.${ending}`
  // The other places of a clear answer fit less well. An unclear one keeps all of them.
  const kept = found === 'yes' ? citations.slice(0, 1) : citations
  const json = `${JSON.stringify(kept.length === 1 ? kept[0] : kept, null, 2)}\n`
  const overwrite = values.overwrite === true
  await writePicture(host, output, picture.bytes, overwrite, signal, {
    path: saved,
    data: new TextEncoder().encode(json),
  })
  return {
    ...result,
    places: kept.map((one) => placeOf(one, host.scanHint)),
    ...facts(output, picture),
    overviewTokens,
    citation: saved,
    check: [
      `${host.program} cite ${quoted(saved)} ${quoted(first)}`,
      ...(values.words === undefined ? [] : [`--words ${quoted(values.words)}`]),
      ...(values['hidden-words'] === undefined ? [] : ['--hidden-words replace']),
      ...(values['tolerant-decoding'] === undefined ? [] : ['--tolerant-decoding partial']),
    ].join(' '),
  }
}

async function jsonOf<File>(
  host: CommandHost<File>,
  path: string,
  { what, use }: { readonly what: string; readonly use: string },
  signal: AbortSignal,
): Promise<unknown> {
  const file = await openFile(host.viewed(await host.open(path, signal)), { signal })
  if (file.source.size > mostFile) throw invalidInput(`This file is too large for ${what}.`)
  try {
    return JSON.parse(new TextDecoder().decode(await readAll(file, { signal })))
  } catch (error) {
    if (error instanceof SyntaxError) throw invalidInput(`${quoted(path)} is no JSON. ${use}`)
    throw error
  }
}

function pointArgument(text: string) {
  const [x, y, ...more] = text.split(',').map((side) => indexArgument(side, '--point'))
  if (x === undefined || y === undefined || more.length) throw invalidInput('Use --point X,Y')
  return { x, y }
}

/** The name of a statistic, or a request or program as JSON or in a file. */
async function measureArgument<File>(host: CommandHost<File>, text: string, signal: AbortSignal) {
  const name = measured.find((name) => name === text)
  if (name) return name
  const use = 'Use --measure mean, minimum, maximum, REQUEST.json or PROGRAM.json.'
  if (!/^\s*\{/u.test(text) && !/\.json$/iu.test(text)) throw invalidInput(use)
  let value: unknown
  if (/\.json$/iu.test(text)) value = await jsonOf(host, text, { what: 'a request', use }, signal)
  else
    try {
      value = JSON.parse(text)
    } catch {
      throw invalidInput(`The text of --measure is no JSON. ${use}`)
    }
  if (!isMeasure(value)) throw invalidInput(`This JSON has no "operation" and no "steps". ${use}`)
  return value
}
/** The library checks what is in it. */
const isMeasure = (value: unknown): value is Exclude<CiteOptions['measure'], string | undefined> =>
  typeof value === 'object' && value !== null && ('operation' in value || 'steps' in value)

/** One citation, a list of them, or a whole answer of `cite`. */
async function citationsOf<File>(
  host: CommandHost<File>,
  path: string,
  signal: AbortSignal,
): Promise<readonly unknown[]> {
  const value = await jsonOf(
    host,
    path,
    { what: 'citations', use: 'Use purejsimage cite CITATION.json FILE.' },
    signal,
  )
  const inside =
    typeof value === 'object' && value !== null && 'citations' in value ? value.citations : value
  const list: readonly unknown[] = Array.isArray(inside) ? inside : [inside]
  if (!list.length || list.length > mostCitations)
    throw invalidInput(`A file must hold 1 to ${mostCitations} citations.`)
  return list
}

const exitCodes = { yes: 0, no: 1, unclear: 2 } as const

/** Look at the places of saved citations again. */
async function check<File>(
  host: CommandHost<File>,
  path: string,
  file: string,
  values: Values,
  signal: AbortSignal,
) {
  const citations = await citationsOf(host, path, signal)
  if (values.output !== undefined && citations.length > 1)
    throw invalidInput('--output takes the picture of one citation, and this file has several.')
  const limits = await host.limits(values.limits, signal)
  const options = {
    ...(await pictureOptions(host, values, host.nameOf(file))),
    ...(limits ? { limits } : {}),
    signal,
  }
  const input = host.viewed(await host.open(file, signal))
  const results: (Pick<ReopenedCitation, 'same' | 'reason'> & {
    /** Left out for a citation that is damaged. */
    readonly checks?: ReopenedCitation['checks']
    readonly parts?: readonly { readonly role: string; readonly text?: string }[]
    readonly value?: ReturnType<typeof shortly>
    readonly notes?: readonly string[]
  })[] = []
  let written = {}
  let failed: ImageError | undefined
  for (const citation of citations) {
    const answer = await reopenWith(JSON.stringify(citation), input, options).catch(
      (error: unknown) => {
        if (signal.aborted || !(error instanceof ImageError)) throw error
        failed ??= error
        results.push({ same: 'unclear', reason: asFlags(error.message, host.scanHint) })
      },
    )
    if (!answer) continue
    const { same, reason, checks, value, regions, picture, overviewTokens, notes } = answer
    results.push({
      same,
      reason: asFlags(reason, host.scanHint),
      checks,
      ...(value ? { value: shortly(value) } : {}),
      parts: regions.map(({ role, text }) => ({ role, ...(text ? { text } : {}) })),
      ...(notes.length ? { notes: notes.map((note) => asFlags(note, host.scanHint)) } : {}),
    })
    if (values.output !== undefined && picture) {
      await writePicture(host, values.output, picture.bytes, values.overwrite === true, signal)
      written = { ...facts(values.output, picture), overviewTokens }
    }
  }
  // One damaged citation does not hide the answers for the others. A file that does not open does.
  if (failed && !results.some(({ checks }) => checks)) throw failed
  const same = (['no', 'unclear', 'yes'] as const).find((answer) =>
    results.some((result) => result.same === answer),
  )
  const [only] = results
  const exitCode = exitCodes[same ?? 'no']
  if (only && results.length === 1)
    return { schemaVersion: 1, ...only, ...written, ...(exitCode ? { exitCode } : {}) }
  return { schemaVersion: 1, same, citations: results, ...(exitCode ? { exitCode } : {}) }
}
