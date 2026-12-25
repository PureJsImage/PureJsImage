import { commandArguments, onceEach } from '../cli/arguments.ts'
import type { CommandHost } from '../cli/host.ts'
import { pictureFormat, writePicture } from '../cli/picture.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { indexArgument, planeOptions, regionArgument } from '../inspect/flags.ts'
import { quoted } from '../inspect/pdf-hint.ts'
import { citeWith } from './cite.ts'
import { openFile, readAll } from './host.ts'
import { reopenWith } from './open.ts'
import type {
  Citation,
  CitedPicture,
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
  limits: string,
  output: string,
  overwrite: { type: 'boolean' },
} as const
const choosing = {
  find: string,
  near: string,
  region: string,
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

const argumentsOf = (args: readonly string[]) =>
  commandArguments('cite', args, { ...choosing, ...shared }, undefined, (name) =>
    name === 'zoom' ? 'Did you mean --region?' : undefined,
  )
type Values = ReturnType<typeof argumentsOf>['values']

/** Words of a question in a file name. */
const slug = (text: string) =>
  (text.match(/[\p{L}\p{N}]+(?:\.[\p{L}\p{N}]+)*/gu) ?? []).join('-').slice(0, 40)

/** `report-cite-p5-23.4-fan-a`: the same question always gives the same name. */
function stemOf(file: string, values: Values) {
  const stem = file.replace(/\.[a-z0-9]{1,8}$/iu, '').replace(/[^\p{L}\p{N}._-]+/gu, '-')
  const { page, dataset, at = [], channel, frame, component, find, near, region } = values
  return [
    stem.slice(0, 100) || 'image',
    'cite',
    ...(page ? [`p${page}`] : []),
    ...(dataset ? [`d${dataset}`] : []),
    ...at.map((text) => text.replace('=', '')),
    ...(channel ? [`c${slug(channel)}`] : []),
    ...(frame ? [`f${frame}`] : []),
    ...(component ? [`v${component}`] : []),
    ...(find ? [slug(find)] : []),
    ...(near ? [slug(near)] : []),
    ...(region ? [region.replaceAll(',', '-')] : []),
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
  return {
    name,
    ...(model === undefined ? {} : { for: model }),
    ...(edge === undefined ? {} : { maxEdge: indexArgument(edge, '--max-edge') }),
    ...(tokens === undefined ? {} : { maxTokens: indexArgument(tokens, '--max-tokens') }),
    ...(values.output === undefined ? {} : { format: pictureFormat(values.output) }),
    ...(await host.fonts(values.fonts)),
  }
}

/** The library names its options. Show them as flags, but leave words of the file alone. */
const asFlags = (message: string) =>
  message
    .replace(
      /\b([Ss]et|and|to) "(find|near|page|region|dataset|limits)"(?= to |[ ,.])/gu,
      '$1 --$2',
    )
    .replaceAll('with "near" or "page"', 'with --near or --page')

/** What a reader needs of a citation. The hashes are in its file. */
function placeOf({ picture, regions, notes }: Citation) {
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
    ...(text ? { text } : {}),
    ...(label ? { row: label } : {}),
    ...(headings.length ? { headings } : {}),
    ...(context ? { group: context } : {}),
    ...(title ? { title } : {}),
    ...(place
      ? { region: { x: place.x, y: place.y, width: place.width, height: place.height } }
      : {}),
    ...(notes.length ? { notes: notes.map(asFlags) } : {}),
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
      error.message.replace(/"(find|near|for|channel|component|frame|stored)"/gu, '--$1'),
    )
    throw new ImageError(error.code, message)
  }
}

/** `purejsimage cite FILE --find TEXT`, or `cite CITATION.json FILE` to look again. */
async function run<File>(host: CommandHost<File>, args: readonly string[], signal: AbortSignal) {
  const { positionals, tokens, values } = argumentsOf(args)
  const given = onceEach(tokens)
  const [first, second, ...more] = positionals
  if (!first || more.length)
    throw invalidInput(
      'Use purejsimage cite FILE --find TEXT, or purejsimage cite CITATION.json FILE.',
    )
  if (second !== undefined) {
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
  if (/\.json$/iu.test(first) && values.find === undefined && values.region === undefined)
    throw invalidInput(`Name the document too: purejsimage cite ${quoted(first)} FILE.`)
  const { find, near, region, component, stored } = values
  if (find === undefined && region === undefined)
    throw invalidInput('Give --find TEXT to look for words in a PDF, or --region X,Y,WIDTH,HEIGHT.')
  const name = host.nameOf(first)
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
    ...(near === undefined ? {} : { near }),
    ...(region === undefined ? {} : { region: regionArgument(region) }),
    ...(component === undefined ? {} : { component: indexArgument(component, '--component') }),
    ...(stored ? { stored } : {}),
  }
  const answer = await citeWith(host.viewed(await host.open(first, signal)), options)
  const { found, reason, picture, overviewTokens, citations, pagesWithoutWords, pagesNotRead } =
    answer
  const result = {
    schemaVersion: 1,
    found,
    reason: asFlags(reason),
    ...(pagesWithoutWords.length ? { pagesWithoutWords } : {}),
    ...(pagesNotRead.length ? { pagesNotRead } : {}),
  }
  if (!picture) return result
  const ending = picture.mimeType === 'image/png' ? 'png' : 'jpg'
  const output = values.output ?? `${stemOf(name, values)}.${ending}`
  const saved = output.replace(/\.[a-z]+$/iu, '.json')
  // The other places of a clear answer fit less well. An unclear one keeps all of them.
  const kept = found === 'yes' ? citations.slice(0, 1) : citations
  const json = `${JSON.stringify(kept.length === 1 ? kept[0] : kept, null, 2)}\n`
  const overwrite = values.overwrite === true
  await writePicture(host, output, picture.bytes, overwrite, signal)
  await writePicture(host, saved, new TextEncoder().encode(json), overwrite, signal)
  return {
    ...result,
    places: kept.map(placeOf),
    ...facts(output, picture),
    overviewTokens,
    citation: saved,
    check: `${host.program} cite ${quoted(saved)} ${quoted(first)}`,
  }
}

/** One citation, a list of them, or a whole answer of `cite`. */
async function citationsOf<File>(
  host: CommandHost<File>,
  path: string,
  signal: AbortSignal,
): Promise<readonly unknown[]> {
  const file = await openFile(host.viewed(await host.open(path, signal)), { signal })
  if (file.source.size > mostFile) throw invalidInput('This file is too large for citations.')
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder().decode(await readAll(file, { signal })))
  } catch (error) {
    if (error instanceof SyntaxError)
      throw invalidInput(`${quoted(path)} is no JSON. Use purejsimage cite CITATION.json FILE.`)
    throw error
  }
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
    readonly notes?: readonly string[]
  })[] = []
  let written = {}
  let failed: ImageError | undefined
  for (const citation of citations) {
    const answer = await reopenWith(JSON.stringify(citation), input, options).catch(
      (error: unknown) => {
        if (signal.aborted || !(error instanceof ImageError)) throw error
        failed ??= error
        results.push({ same: 'unclear', reason: asFlags(error.message) })
      },
    )
    if (!answer) continue
    const { same, reason, checks, regions, picture, overviewTokens, notes } = answer
    results.push({
      same,
      reason,
      checks,
      parts: regions.map(({ role, text }) => ({ role, ...(text ? { text } : {}) })),
      ...(notes.length ? { notes: notes.map(asFlags) } : {}),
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
