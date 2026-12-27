import type { Change } from './judge.ts'
import {
  type ChangeReport,
  type DocumentChanges,
  type FigureChange,
  type FigurePlace,
  type FolderChanges,
  type Found,
  important,
  type PictureChange,
  type TextPlace,
  type WordChange,
} from './types.ts'

/** An answer stays about this long, so that it is quick to read. */
const mostLetters = 4000

const cut = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most - 1)}…` : text

/** How the new picture differs as a whole, in words. */
export function described({
  verdict,
  scale = 1,
  cut: kept,
  wider,
  brighter = 0,
  mirrored,
  turned,
  formats,
}: Found) {
  const parts: string[] = []
  if (mirrored && verdict !== 'mirrored') parts.push('mirrored')
  if (turned) parts.push(`turned by ${turned} degrees clockwise`)
  if (scale !== 1) parts.push(`${scale < 1 ? 'smaller' : 'larger'}, ${scale} times the width`)
  if (formats) parts.push(`saved as ${formats[1]} instead of ${formats[0]}`)
  if (kept) parts.push(`${Math.round(100 * kept)}% of the old picture is left`)
  if (wider) parts.push(`shows ${Math.round(100 * (wider - 1))}% more than before`)
  if (brighter)
    parts.push(`${brighter > 0 ? 'brighter' : 'darker'} by ${Math.abs(brighter)} of 255 levels`)
  return parts.join(', ')
}

/** Says of the unchanged pictures in how many ways they were saved. */
function sameLine(pictures: readonly PictureChange[]) {
  const same = pictures.filter(({ verdict }) => verdict === 'same')
  const kinds: [string, (picture: PictureChange) => boolean | undefined][] = [
    ['with the same bytes', (p) => p.identical],
    ['smaller', ({ scale = 1 }) => scale < 1],
    ['larger', ({ scale = 1 }) => scale > 1],
    ['in another format', (p) => !!p.formats],
    ['a little brighter or darker', (p) => !!p.brighter],
    ['without a strip at an edge', (p) => !!p.cut],
    ['with a strip more at an edge', (p) => !!p.wider],
    ['saved again', (p) => !p.identical && !described(p)],
  ]
  return kinds
    .flatMap(([words, test]) => {
      const found = same.filter(test)
      if (!found.length) return []
      const names = found.length < 4 ? ` (${found.map((p) => p.new).join(', ')})` : ''
      return [`${found.length} ${words}${names}`]
    })
    .join(', ')
}

const boxes = (changes: readonly Change[] = [], most: number) => ({
  ...(changes.length
    ? {
        changes: changes.slice(0, most).map(({ old, new: next, kind }) => ({
          old,
          new: next,
          ...(kind === 'color' ? { kind } : {}),
        })),
      }
    : {}),
  ...(changes.length > most ? { more: changes.length - most } : {}),
})

const unsureCopy =
  'It can be a copy of the old picture in `like`. That is not certain, so look at both.'

function pictureEntry(picture: PictureChange, most: number) {
  const { verdict, old, new: next, was, like, reason, changes } = picture
  const about = described(picture)
  return {
    verdict,
    ...(old === next ? { name: next } : { ...(old && { old }), ...(next && { new: next }) }),
    ...(was && { was }),
    ...(like && { like }),
    ...(about && { about }),
    ...(reason ? { reason } : like ? { reason: unsureCopy } : {}),
    ...boxes(changes, most),
  }
}

const placed = ({ page, box }: FigurePlace) => ({ page, box })

function figureEntry(figure: FigureChange, most: number) {
  const { verdict, name, old, new: next, was, like, reason, changes } = figure
  // The size on the page and the format inside of the file say little here.
  const about = described({ verdict, ...pick(figure) })
  return {
    verdict,
    name,
    ...(old && { old: placed(old) }),
    ...(next && { new: placed(next) }),
    ...(was && { was: { name: was.name, ...placed(was) } }),
    ...(like && { like: { name: like.name, ...placed(like) } }),
    ...(about && { about }),
    ...(reason ? { reason } : like ? { reason: unsureCopy } : {}),
    ...boxes(changes, most),
  }
}

const pick = ({ brighter, cut: kept, mirrored, turned }: FigureChange) => ({
  ...(brighter && { brighter }),
  ...(kept && { cut: kept }),
  ...(mirrored && { mirrored }),
  ...(turned && { turned }),
})

function wordEntry(change: WordChange, letters: number) {
  const side = ({ page, box, text, unsure }: TextPlace) => ({
    page,
    box,
    text: cut(text, letters),
    ...(unsure && { unsure }),
  })
  const { kind, old, new: next, part, near, was, times, lines } = change
  return {
    kind,
    ...(old && { old: side(old) }),
    ...(next && { new: side(next) }),
    ...(part && (part.old !== old?.text || part.new !== next?.text) && { part }),
    ...(near && { near }),
    ...(was && { was }),
    ...(times && { times }),
    ...(lines && { lines }),
  }
}

/** The largest form of a list that fits, with fewer places for each entry or fewer entries. */
function fitted<T>(
  items: readonly T[],
  forms: readonly ((item: T) => object)[],
  room: number,
): string[] {
  let shown: string[] = []
  for (const form of forms) {
    shown = items.map((item) => JSON.stringify(form(item)))
    if (shown.reduce((sum, text) => sum + text.length + 2, 0) <= room) return shown
  }
  let used = 0
  return shown.filter((text) => {
    used += text.length + 2
    return used <= room
  })
}

function ranked<T extends { readonly verdict: Found['verdict'] }>(all: readonly T[]) {
  return important.flatMap((verdict) => all.filter((item) => item.verdict === verdict))
}

const list = (name: string, lines: readonly string[]) =>
  lines.length ? [`"${name}":[\n${lines.join(',\n')}\n]`] : []

const missing = (count: number, what: string) =>
  count ? [`${count} more ${what} did not fit here. Use --all to list everything.`] : []

/** Pictures and figures in a new place, as short lines. */
function movedLines(report: ChangeReport) {
  if (report.kind === 'pictures')
    return report.pictures
      .filter(({ verdict }) => verdict === 'moved')
      .map(({ old, new: next }) => `${old} is now ${next}`)
  return report.figures
    .filter(({ verdict }) => verdict === 'moved')
    .map(({ name, old, new: next }) =>
      old?.page === next?.page
        ? `${name}: page ${next?.page}`
        : `${name}: page ${old?.page} to ${next?.page}`,
    )
}

export interface AnswerOptions {
  /** List every entry with everything that is known. */
  readonly all?: boolean
  /** More that the command did, such as the name of a file it wrote. */
  readonly more?: Readonly<Record<string, string>>
}

const everything = 1e9

function pictureLists({ pictures }: FolderChanges, room: number) {
  const items = ranked(pictures)
  const forms = [100, 3, 1].map((most) => (item: PictureChange) => pictureEntry(item, most))
  const changed = fitted(items, forms, room)
  return {
    lists: list('changed', changed),
    notes: missing(items.length - changed.length, 'changed pictures'),
  }
}

function documentLists({ figures, words }: DocumentChanges, room: number) {
  const items = ranked(figures)
  const forms = [100, 3, 1].map((most) => (item: FigureChange) => figureEntry(item, most))
  const texts = [room === everything ? everything : 400, 120, 60].map(
    (letters) => (item: WordChange) => wordEntry(item, letters),
  )
  const length = (lines: readonly string[]) => lines.join(',\n').length
  // The words take what the pictures leave, and at least half.
  const least = Math.min(room / 2, length(fitted(words, texts, room)))
  const changed = fitted(items, forms, room - least)
  const said = fitted(words, texts, room - length(changed))
  return {
    lists: [...list('words', said), ...list('changed', changed)],
    notes: [
      ...missing(words.length - said.length, 'changes of the words'),
      ...missing(items.length - changed.length, 'changed pictures'),
    ],
  }
}

/** The report as JSON with one entry on each line. */
export function answerOf(report: ChangeReport, { all, more = {} }: AnswerOptions = {}) {
  const { failed, summary } = report
  const same = report.kind === 'pictures' ? sameLine(report.pictures) : ''
  const moved = movedLines(report)
  const [names, files] = all ? [moved, failed] : [moved.slice(0, 12), failed.slice(0, 5)]
  const notes = [
    ...report.notes,
    ...missing(moved.length - names.length, 'moved pictures'),
    ...missing(failed.length - files.length, 'files that cannot be read'),
  ]
  const head = [
    '"schemaVersion":1',
    `"summary":${JSON.stringify(summary)}`,
    ...(same ? [`"same":${JSON.stringify(same)}`] : []),
  ]
  const tail = (notes: readonly string[]) => [
    ...(names.length ? [`"moved":${JSON.stringify(names)}`] : []),
    ...(files.length ? [`"failed":${JSON.stringify(files)}`] : []),
    ...(notes.length ? [`"notes":${JSON.stringify(notes)}`] : []),
    ...Object.entries(more).map(([name, text]) => `"${name}":${JSON.stringify(text)}`),
  ]
  const fixed = [...head, ...tail(notes)].join(',\n').length
  const room = all ? everything : Math.max(1500, mostLetters - fixed - 100)
  const made = report.kind === 'pictures' ? pictureLists(report, room) : documentLists(report, room)
  return `{${[...head, ...made.lists, ...tail([...notes, ...made.notes])].join(',\n')}}`
}
