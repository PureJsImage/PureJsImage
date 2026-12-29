import { cancellable } from '../abort.ts'
import type { Area } from '../engine/types.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import { readCitation } from './check.ts'
import { quoted, whereOf } from './choose.ts'
import { checkPicture, type Known, openPaper, pictureFields } from './cite.ts'
import { aboutFile, compare } from './compare.ts'
import { withNumber } from './compare-value.ts'
import { strikeNote } from './crossed.ts'
import { decimalMarkAt } from './decimal-mark.ts'
import { placeAt } from './find.ts'
import { type Host, identify, type OpenedFile, openFile } from './host.ts'
import type { Match } from './match.ts'
import { compareNotes, notesOfDrawing, notesOfMatch, notesOfWords, notRead } from './notes.ts'
import type { NumberContext } from './number-context.ts'
import { citePage, outward, pageTokens } from './page.ts'
import type { Paper } from './paper.ts'
import { drawCited } from './picture.ts'
import { isNoNumber, printed, printedAgain } from './printed.ts'
import { type Spectral, spectral } from './spectral.ts'
import type { Turn } from './turn.ts'
import type { Citation, CitedRegion, PictureOptions, ReopenedCitation } from './types.ts'

export const reopenWith = (value: unknown, host: Host, options: PictureOptions) =>
  reopenUsing(value, host, options, openFile, spectral)

export const reopenUsing = (
  value: unknown,
  host: Host,
  options: PictureOptions,
  open: typeof openFile,
  readers: Spectral,
): Promise<ReopenedCitation> =>
  cancellable(
    reopen(value, () => open(host, options), options, readers),
    options.signal,
  )

/** Look at a citation in a file. `known` is a file that is open already. */
export function reopenIn(
  value: unknown,
  open: () => OpenedFile | Promise<OpenedFile>,
  options: PictureOptions,
  known?: Known,
) {
  return reopen(value, open, options, spectral, known)
}

async function reopen(
  value: unknown,
  open: () => OpenedFile | Promise<OpenedFile>,
  options: PictureOptions,
  readers: Spectral,
  known?: Known,
): Promise<ReopenedCitation> {
  const { citation, unknown } = readCitation(value)
  const others = unknown.length
    ? [
        `The citation has other fields that were not checked: ${unknown.slice(0, 5).map(quoted).join(', ')}${unknown.length > 5 ? ` and ${unknown.length - 5} more` : ''}.`,
      ]
    : []
  checkKeys(options, pictureFields, 'option')
  checkPicture(options)
  const file = await open()
  if (citation.spectrum) {
    const { reopenRatio } = await readers.ratios()
    return reopenRatio(file, citation, options, known, unknown)
  }
  const { page } = citation.picture
  if (page === undefined) return reopenPicture(citation, file, options, others, readers, known)
  if (!file.pdf) {
    const { sha256 } = await identify(file, options.signal)
    return missing(
      sha256 === citation.file.sha256,
      'This file is not a PDF, so it has no pages.',
      pageTokens(citation.size, options),
    )
  }
  if (known?.paper)
    return reopenPage(citation, file, known.paper, known.identity, page, options, others)
  const { paper, identity } = await openPaper(file, options)
  try {
    return await reopenPage(citation, file, paper, identity, page, options, others)
  } finally {
    paper.close()
  }
}

const missing = (file: boolean, reason: string, overviewTokens: number): ReopenedCitation => ({
  same: 'no',
  reason,
  checks: { file },
  regions: [],
  overviewTokens,
  notes: [],
})

const bare = ({ role, x, y, width, height, text, page }: CitedRegion) => ({
  ...(page ? { page } : {}),
  role,
  x,
  y,
  width,
  height,
  ...(text ? { text } : {}),
})

/** One pixel is rounding. */
const isNear = (a: Area, b: Area) =>
  Math.abs(a.x - b.x) <= 1 &&
  Math.abs(a.y - b.y) <= 1 &&
  Math.abs(a.x + a.width - b.x - b.width) <= 1 &&
  Math.abs(a.y + a.height - b.y - b.height) <= 1

interface Again {
  /** The words in this file, and its own parts around them. */
  readonly match?: Match
  readonly number?: NumberContext | undefined
  /** False when the words that were looked for do not stand there. */
  readonly holds?: boolean
  readonly parts?: boolean
  readonly turn?: Turn
  readonly notes?: readonly string[]
  readonly doubt?: string
}

/** Read the row and the headings of the place again, because anyone can change a citation. */
async function readAgain(
  paper: Paper,
  { find, row, heading, regions, size, turn }: Citation,
  page: number,
  from: number | undefined,
): Promise<Again | undefined> {
  const [first] = regions
  if (!first) return
  const isNamed = row !== undefined || heading !== undefined
  if (find === undefined && !isNamed)
    return regions.length === 1 && !turn
      ? undefined
      : {
          doubt:
            'The citation does not say what was looked for, so its row and headings cannot be checked.',
        }
  const named = isNamed
    ? await (await import('./ask.ts')).namedAt(
        paper,
        page,
        { row, heading },
        first,
        undefined,
        from,
      )
    : undefined
  const place = find === undefined ? named : await placeAt(paper, page, find, first)
  if (!place) return { holds: false }
  const { context, match } = place
  const fit =
    context.parts.length === regions.length &&
    context.parts.every((part, i) => {
      const given = regions[i]
      return (
        given &&
        part.role === given.role &&
        part.page === given.page &&
        isNear(part.page ? part : outward(part, size), given)
      )
    }) &&
    context.turn === (turn ?? 0)
  return {
    ...(match ? { match } : {}),
    number: context.number,
    turn: context.turn,
    notes: named?.notes ?? [
      ...(find === undefined || !match ? [] : notesOfMatch(find, match)),
      ...context.notes,
    ],
    parts: fit,
    ...(fit
      ? {}
      : {
          doubt: `The citation names other parts than this check, which finds the place ${whereOf(place)}. Look at both.`,
        }),
  }
}

async function reopenPage(
  citation: Citation,
  file: OpenedFile,
  paper: Paper,
  identity: Citation['file'],
  page: number,
  options: PictureOptions,
  others: readonly string[],
): Promise<ReopenedCitation> {
  const same = identity.sha256 === citation.file.sha256
  const { size, find, row, heading } = citation
  const asked = find ?? row ?? heading
  const overviewTokens = pageTokens(size, options)
  if (page > paper.count)
    return missing(
      same,
      `This file has ${paper.count} page${paper.count === 1 ? '' : 's'}, and the citation names page ${page}.`,
      overviewTokens,
    )
  if (!paper.countIn(page, size))
    return missing(same, `Page ${page} has another shape in this file.`, overviewTokens)
  const { words, unread } = await paper.text(page)
  const hasWords = words.length > 0
  // Without the words of the page, the file and its pixels say nothing about the claimed ones, or
  // about which parts belong to a place.
  const [place, ...more] = citation.regions
  const claims = asked !== undefined || place?.text !== undefined || more.length || citation.turn
  const pictured = hasWords ? undefined : await import('./picture-words.ts')
  const reader = pictured?.readerOf(citation)
  const unchecked =
    hasWords || !claims
      ? undefined
      : pictured && reader
        ? pictured.notReadAgain(reader)
        : `The words and parts of the citation are not checked. ${unread === undefined ? 'This page has no stored words.' : notRead(unread)}`
  let from: number | undefined
  for (const part of more) {
    const earlier = part.page
    if (!earlier) continue
    const grid = await paper.grid(earlier)
    if (part.x + part.width > grid.width || part.y + part.height > grid.height)
      return missing(
        same,
        `The cited name is outside page ${earlier}. Check the page size.`,
        overviewTokens,
      )
    from = Math.min(from ?? page, earlier)
  }
  const again = hasWords ? await readAgain(paper, citation, page, from) : undefined
  const turn = again?.turn ?? citation.turn
  // The citation of these parts in this file.
  const now = from
    ? await (await import('./ask.ts')).citeParts(
        paper,
        identity,
        page,
        citation.regions,
        turn,
        (same && again?.notes) || [],
        { row, heading, alone: true },
        file.platform,
      )
    : await citePage(
        paper,
        {
          file: identity,
          page,
          parts: citation.regions.map(({ role, x, y, width, height }) => ({
            role,
            x,
            y,
            width,
            height,
          })),
          find,
          row,
          heading,
          ...(turn ? { turn } : {}),
          notes: [
            ...((same && again?.notes) || []),
            ...(await notesOfWords(paper, page, citation.regions)),
          ],
        },
        file.platform,
      )
  const shown = now.regions.filter((part) => !part.page)
  const { picture, warnings } = await drawCited(
    paper,
    { ...now, regions: shown },
    file.platform,
    options,
    options.signal,
  )
  const { match } = again ?? {}
  const strike = strikeNote(now.notes)
  const number =
    !strike && match && asked !== undefined
      ? printed(
          find ?? match.text,
          match,
          words,
          again?.number,
          await decimalMarkAt(paper, page, now.regions[0], match.text),
        )
      : undefined
  const notes = [
    ...now.notes,
    // Older citations do not say why they have no number.
    ...(number && 'why' in number && (citation.value || citation.notes.some(isNoNumber))
      ? [number.why]
      : []),
    ...(await notesOfDrawing(paper, page, shown, warnings)),
  ]
  const { doubts, remarks } = aboutFile(citation.file, identity)
  const silent = now.regions.findIndex(
    ({ text }, i) => text && citation.regions[i]?.text === undefined,
  )
  const compared = compare(citation, {
    file: same,
    texts: now.regions.map(({ text }) => (hasWords ? (text ?? '') : undefined)),
    pixels: now.regions.map(({ pixels }) => pixels),
    holds: again?.holds,
    parts: same ? again?.parts : undefined,
    unchecked,
    doubts: [
      ...doubts,
      ...(strike ? [strike] : []),
      ...(again?.doubt ? [again.doubt] : []),
      ...(silent < 0 ? [] : ['It does not have all words that stand there.']),
    ],
    remarks: [...remarks, ...others, ...compareNotes(citation.notes, notes)],
  })
  const printing = reader ? undefined : printedAgain(citation.value, number)
  return {
    // Other words at the place say already that it has another number.
    ...(printing && compared.same === 'no'
      ? { ...compared, checks: { ...compared.checks, value: false } }
      : withNumber(printing, compared)),
    regions: now.regions.map(bare),
    picture,
    overviewTokens,
    notes,
  }
}

async function reopenPicture(
  citation: Citation,
  file: OpenedFile,
  options: PictureOptions,
  others: readonly string[],
  readers: Spectral,
  known: Known | undefined,
): Promise<ReopenedCitation> {
  const identity = known?.identity ?? (await identify(file, options.signal))
  const same = identity.sha256 === citation.file.sha256
  const { regions, size, picture, range, turn, value } = citation
  const asked = citation.find ?? citation.row ?? citation.heading
  const [place] = regions
  if (!place) throw invalidInput('This citation has no parts.')
  const { lookAt, overview } = await import('./image.ts')
  const number = value && (await import('./number.ts'))
  const again = value && (await number?.calculateAgain(file, citation, value, options, readers))
  let now: Awaited<ReturnType<typeof lookAt>>
  try {
    // The same file gives its own range again. In another file the old one shows what changed.
    now = await (number?.look ?? lookAt)(file, picture, place, options, same ? undefined : range)
  } catch (error) {
    options.signal?.throwIfAborted()
    // Another file can lack the figure, the plane or the part. So does this one after a change.
    const isMissing = same ? error instanceof ImageError && error.code === 'INVALID_INPUT' : true
    if (!isMissing || !(error instanceof Error)) throw error
    return missing(
      same,
      `${same ? 'The file is the same, but' : 'This is another file, and'} it has no such place. ${error.message}`,
      overview(size, options),
    )
  }
  const { overviewTokens } = now
  // A measurement has the hash of every file that it reads.
  const more = value && 'request' in value ? undefined : now.more
  const notes = [...now.notes.filter((note) => note !== now.more || more), ...(again?.notes ?? [])]
  const seen = { picture: now.picture, notes }
  if (now.size.width !== size.width || now.size.height !== size.height)
    return {
      ...missing(
        same,
        `The picture has ${now.size.width} x ${now.size.height} pixels in this file, and the citation was made for ${size.width} x ${size.height}.`,
        overviewTokens,
      ),
      ...seen,
    }
  const { doubts, remarks } = aboutFile(citation.file, identity)
  // Words and several parts belong to pages of a PDF. Nothing here can confirm them.
  const claims = regions.length > 1 || place.text !== undefined || asked !== undefined || turn
  const moved = same && range && !(now.range?.[0] === range[0] && now.range[1] === range[1])
  const compared = compare(
    { ...citation, regions: [place] },
    {
      file: same,
      texts: [undefined],
      pixels: [now.pixels],
      doubts: [
        ...doubts,
        ...(claims
          ? ['The citation gives words or more parts, and only a PDF page can confirm these.']
          : []),
        ...(moved
          ? [
              `The citation shows ${range[0]} as black and ${range[1]} as white. ${now.range ? `This file gives ${now.range[0]} and ${now.range[1]}` : 'This file gives no such values'}.`,
            ]
          : []),
        ...(more === undefined ? [] : [more]),
      ],
      remarks: [
        ...remarks,
        ...others,
        ...(range || !now.range
          ? []
          : ['It does not say which measured values are black and white.']),
        // A calculation that failed says nothing about the notes that it gave before.
        ...(again && !again.notes ? [] : compareNotes(citation.notes, notes)),
      ],
    },
  )
  return {
    ...(now.warning
      ? { ...compared, same: 'unclear' as const, reason: now.warning }
      : withNumber(again, compared)),
    regions: [{ role: 'place', ...now.region }],
    overviewTokens,
    ...seen,
  }
}
