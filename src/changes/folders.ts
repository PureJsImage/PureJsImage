import { invalidInput } from '../errors.ts'
import { compareNames } from '../inspect/collection.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { withInput } from '../inspect/inspect.ts'
import type { ImageSource } from '../source.ts'
import { hashSourceWith, IncrementalSha256 } from '../source-identity.ts'
import { type Item, Matcher } from './matcher.ts'
import { type Picture, pictureOf } from './read.ts'
import { type Failure, reportOf } from './report.ts'
import type { ChangeOptions, FolderChanges, PictureChange } from './types.ts'

/** A file of one version. */
export interface Input {
  readonly file: string
  readonly source: ImageSource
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
  frames: number
}

function itemOf(input: Input, platform: FormatPlatform, options: ChangeOptions): FileItem {
  const { file, source } = input
  const abort = options.signal ? { signal: options.signal } : {}
  const digest = async (source: ImageSource) => {
    const hash = platform.sha256?.() ?? new IncrementalSha256()
    return (await hashSourceWith(hash, source, abort)).digest
  }
  return {
    input,
    name: file,
    frames: 1,
    async open<T>(use: (picture: Picture) => Promise<T>): Promise<T> {
      const name = file.slice(file.lastIndexOf('/') + 1)
      return withInput(
        source,
        { ...abort, name },
        async (session) => {
          const picture = await pictureOf(session, platform, abort)
          this.frames = picture.frames
          return use(picture)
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

/** Compares the pictures of two folders, or of two lists of files. */
export async function compareFiles(
  old: readonly Input[],
  next: readonly Input[],
  platform: FormatPlatform,
  options: ChangeOptions,
  failed: readonly Failure[] = [],
): Promise<FolderChanges> {
  const items = (inputs: readonly Input[], side: string) => {
    if (!inputs.length) throw invalidInput(`The ${side} version has no files.`)
    return [...inputs]
      .sort((a, b) => compareNames(a.file, b.file))
      .map((input) => itemOf(input, platform, options))
  }
  const [olds, news] = [items(old, 'old'), items(next, 'new')]
  const matcher = new Matcher<FileItem>(options)
  const outcomes = await matcher.run(olds, news, sameNames(olds, news))
  const pictures = outcomes
    .map(
      ({ old, new: next, was, ...found }): PictureChange => ({
        ...found,
        ...(old ? { old: old.name } : {}),
        ...(next ? { new: next.name } : {}),
        ...(was ? { was: was.name } : {}),
      }),
    )
    .sort((a, b) => compareNames(a.new ?? a.old ?? '', b.new ?? b.old ?? ''))
  const several = news.filter(({ frames }) => frames > 1).length
  return reportOf(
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
          `${several} new files have several pictures or frames. Only the first of each was compared.`,
        ]
      : [],
  )
}
