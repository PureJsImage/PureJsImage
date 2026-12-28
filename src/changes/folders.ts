import { invalidInput } from '../errors.ts'
import { compareNames } from '../inspect/collection.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { withInput } from '../inspect/inspect.ts'
import { type ImageSource, MemorySource } from '../source.ts'
import { hashSourceWith, IncrementalSha256 } from '../source-identity.ts'
import { type Item, Matcher, type Outcome } from './matcher.ts'
import type { Planes } from './planes.ts'
import { type Picture, pictureOf } from './read.ts'
import { type Failure, reportOf, withPictures } from './report.ts'
import type { Scene, Shoot } from './shots.ts'
import { type ChangeOptions, type FolderChanges, important, type PictureChange } from './types.ts'

/** A file of one version. */
export interface Input {
  readonly file: string
  readonly source: ImageSource
}

/** The files of both versions. */
export interface Versions {
  readonly old: readonly Input[]
  readonly next: readonly Input[]
  /** The caller chose two single pictures. They belong together, whatever their names are. */
  readonly pair?: boolean
  /** Files that were left out before. */
  readonly failed?: readonly Failure[]
}

/** The name without its ending, and without a difference between large and small letters. */
const stem = (name: string) => name.replace(/(?<=[^/])\.[^./]{1,5}$/u, '').toLowerCase()

/** Pairs files with the same name. The ending may differ when the rest of the name is unique. */
export function sameNames<T extends { readonly name: string }>(
  old: readonly T[],
  next: readonly T[],
) {
  const partners = new Map<T, T>()
  const taken = new Set<T>()
  for (const key of [(name: string) => name, (name: string) => name.toLowerCase(), stem]) {
    const byName = (list: readonly T[]) => Map.groupBy(list, ({ name }) => key(name))
    const from = byName(old.filter((item) => !taken.has(item)))
    const to = byName(next.filter((item) => !partners.has(item)))
    for (const [name, [one, ...more]] of to) {
      const [other, ...others] = from.get(name) ?? []
      if (!one || !other || more.length || others.length) continue
      partners.set(one, other)
      taken.add(other)
    }
  }
  return partners
}

interface FileItem extends Item {
  readonly input: Input
  /** 0 until the file is opened. */
  frames: number
}

function itemOf(
  input: Input,
  platform: FormatPlatform,
  options: ChangeOptions,
  reuse: boolean,
): FileItem {
  const { file, source } = input
  let full: Planes | undefined
  const abort = options.signal ? { signal: options.signal } : {}
  const digest = async (source: ImageSource) => {
    const hash = platform.sha256?.() ?? new IncrementalSha256()
    return (await hashSourceWith(hash, source, abort)).digest
  }
  return {
    input,
    name: file,
    frames: 0,
    async open<T>(use: (picture: Picture) => Promise<T>): Promise<T> {
      const name = file.slice(file.lastIndexOf('/') + 1)
      return withInput(
        source,
        { ...abort, name },
        async (session) => {
          const picture = await pictureOf(session, platform, abort)
          this.frames = picture.frames
          if (!reuse || picture.width * picture.height > 1024 * 1024) return use(picture)
          // Each row of the sheet can ask for the same picture. Keep only the
          // full size view on white, for one pair of pictures already in memory.
          return use({
            ...picture,
            async read(width, height, ground) {
              if (ground !== undefined || width !== picture.width || height !== picture.height)
                return picture.read(width, height, ground)
              full ??= await picture.read(width, height)
              return full
            },
          })
        },
        await platform.formats.discover(),
      )
    },
    async identical(other: FileItem) {
      const theirs = other.input.source
      return source.size === theirs.size && (await digest(source)) === (await digest(theirs))
    },
  }
}

function sceneOf({ old, new: next, verdict, changes = [] }: Outcome<FileItem>): Scene {
  const shoot =
    (item: FileItem): Shoot =>
    (boxes, room) =>
      item.open(async (picture) => (await import('./shots.ts')).shootPicture(picture, boxes, room))
  return {
    name: (next ?? old)?.name ?? '',
    what: verdict,
    ...(old ? { old: shoot(old) } : {}),
    ...(next ? { new: shoot(next) } : {}),
    places: changes,
  }
}

/** Compares the pictures of two folders, or of two lists of files. */
export async function compareFiles(
  { old, next, pair, failed = [] }: Versions,
  platform: FormatPlatform,
  options: ChangeOptions,
): Promise<FolderChanges> {
  const reuse = !!(
    pair &&
    (options.sheet || options.pictures) &&
    old[0]?.source instanceof MemorySource &&
    next[0]?.source instanceof MemorySource
  )
  const items = (inputs: readonly Input[], side: string) => {
    if (!inputs.length) throw invalidInput(`The ${side} version has no files.`)
    return [...inputs]
      .sort((a, b) => compareNames(a.file, b.file))
      .map((input) => itemOf(input, platform, options, reuse))
  }
  const [olds, news] = [items(old, 'old'), items(next, 'new')]
  const matcher = new Matcher<FileItem>(options)
  const partners = sameNames(olds, news)
  const [one, two] = [olds[0], news[0]]
  if (pair && one && two) partners.set(two, one)
  const outcomes = await matcher.run(olds, news, partners)
  const pictures = outcomes
    .map(
      ({ old, new: next, was, like, ...found }): PictureChange => ({
        ...found,
        ...(old ? { old: old.name } : {}),
        ...(next ? { new: next.name } : {}),
        ...(was ? { was: was.name } : {}),
        ...(like ? { like: like.name } : {}),
      }),
    )
    .sort((a, b) => compareNames(a.new ?? a.old ?? '', b.new ?? b.old ?? ''))
  const several = outcomes.filter(({ old, new: next }) =>
    [old, next].some((item) => item && item.frames > 1),
  ).length
  const other = outcomes.flatMap(({ old, new: next }) =>
    old?.frames && next?.frames && old.frames !== next.frames
      ? [`${next.name} (${old.frames} before, ${next.frames} now)`]
      : [],
  )
  const report = reportOf(
    pictures,
    [
      ...failed,
      ...matcher.failed.map(({ item, message }) => ({
        file: `${news.includes(item) ? 'new' : 'old'}/${item.name}`,
        message,
      })),
    ],
    several
      ? [
          `${several === 1 ? '1 file has' : `${several} files have`} several pictures or frames. Only the first of each was compared.`,
          ...(other.length
            ? [
                `The number of pictures or frames changed in ${other.slice(0, 5).join(', ')}${other.length > 5 ? ` and ${other.length - 5} more` : ''}.`,
              ]
            : []),
        ]
      : [],
  )
  const scenes = () =>
    important.flatMap((verdict) =>
      outcomes.filter((outcome) => outcome.verdict === verdict).map(sceneOf),
    )
  return withPictures(report, scenes, platform, options)
}
