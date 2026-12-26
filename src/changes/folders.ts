import { throwIfAborted } from '../abort.ts'
import { nextTurn } from '../engine/turn.ts'
import { invalidInput } from '../errors.ts'
import { compareNames } from '../inspect/collection.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { withInput } from '../inspect/inspect.ts'
import { reduce } from '../locate/features.ts'
import type { ImageSource } from '../source.ts'
import { hashSourceWith, IncrementalSha256 } from '../source-identity.ts'
import { comparePictures, type Judgement } from './judge.ts'
import { type Picture, pictureOf } from './read.ts'
import { Part, type Thumb, thumbOf } from './thumb.ts'
import type { ChangeOptions, PictureChange, Verdict } from './types.ts'

/** A file of one version. */
export interface Input {
  readonly file: string
  readonly source: ImageSource
}

export interface Failure {
  readonly file: string
  readonly message: string
}

/** What the comparison keeps of a file: a tiny view, never the picture. */
interface Known {
  readonly input: Input
  thumb?: Thumb | undefined
  failed?: boolean
}

const stem = (name: string) => name.replace(/(?<=[^/])\.[^./]{1,5}$/u, '').toLowerCase()

/** Pairs files with the same name. The ending may differ when the rest of the name is unique. */
export function pairs(old: readonly Known[], next: readonly Known[]) {
  const partners = new Map<Known, Known>()
  const taken = new Set<Known>()
  for (const key of [(name: string) => name, (name: string) => name.toLowerCase(), stem]) {
    const byName = (list: readonly Known[]) => Map.groupBy(list, ({ input }) => key(input.file))
    const [from, to] = [
      byName(old.filter((item) => !taken.has(item))),
      byName(next.filter((item) => !partners.has(item))),
    ]
    for (const [name, [one, ...more]] of to) {
      const [other, ...others] = from.get(name) ?? []
      if (!one || !other || more.length || others.length) continue
      partners.set(one, other)
      taken.add(other)
    }
  }
  return partners
}

/** The verdict for two pictures that belong together, with mirrored and turned ones apart. */
export function verdictOf({ verdict, remarks }: Judgement): Verdict {
  if (verdict !== 'same') return verdict
  return remarks.mirrored ? 'mirrored' : remarks.turned ? 'turned' : 'same'
}

const describe = (
  judged: Judgement,
  old: Picture,
  next: Picture,
): Omit<PictureChange, 'old' | 'new'> => ({
  verdict: verdictOf(judged),
  ...(judged.reason ? { reason: judged.reason } : {}),
  ...judged.remarks,
  ...(old.format !== next.format ? { formats: [old.format, next.format] as const } : {}),
  ...(judged.changes.length ? { changes: judged.changes } : {}),
})

/** The most old pictures that are compared in full with one new picture. */
const mostLooks = 3
/** A smaller resemblance of the tiny views does not lead to the same picture. */
const similar = 0.8

export class Folders {
  readonly #platform: FormatPlatform
  readonly #options: ChangeOptions
  readonly failed: Failure[] = []
  readonly notes: string[] = []
  #several = 0

  constructor(platform: FormatPlatform, options: ChangeOptions) {
    this.#platform = platform
    this.#options = options
  }

  get #abort() {
    return this.#options.signal ? { signal: this.#options.signal } : {}
  }

  /** Opens one file for as long as `use` runs. */
  async open<T>({ file, source }: Input, use: (picture: Picture) => Promise<T>): Promise<T> {
    const discover = await this.#platform.formats.discover()
    const name = file.slice(file.lastIndexOf('/') + 1)
    return withInput(
      source,
      { ...this.#abort, name },
      async (session) => use(await pictureOf(session, this.#platform, this.#abort)),
      discover,
    )
  }

  #fail(item: Known, side: string, error: unknown) {
    throwIfAborted(this.#options.signal)
    if (item.failed) return
    item.failed = true
    const message = error instanceof Error ? error.message : 'Check its format.'
    this.failed.push({ file: `${side}/${item.input.file}`, message })
  }

  /** Reads the facts of a file, and remembers it when it is not a picture. */
  async #readable(item: Known, side: string) {
    if (item.failed) return false
    try {
      await this.open(item.input, async (picture) => {
        if (picture.frames > 1) this.#several++
      })
      return true
    } catch (error) {
      this.#fail(item, side, error)
      return false
    }
  }

  async #digest({ source }: Input) {
    const hash = this.#platform.sha256?.() ?? new IncrementalSha256()
    return (await hashSourceWith(hash, source, this.#abort)).digest
  }

  async #identical(a: Input, b: Input) {
    if (a.source.size !== b.source.size) return false
    return (await this.#digest(a)) === (await this.#digest(b))
  }

  async #compare(old: Known, next: Known) {
    return this.open(old.input, (before) =>
      this.open(next.input, async (after) => {
        const judged = await comparePictures(keeping(before, old), keeping(after, next))
        return describe(judged, before, after)
      }),
    )
  }

  async #thumb(item: Known, side: string): Promise<Thumb | undefined> {
    if (!item.thumb && !item.failed)
      try {
        await this.open(item.input, async (picture) => {
          const by = Math.min(1, 128 / Math.max(picture.width, picture.height))
          await keeping(picture, item).read(
            Math.max(1, Math.round(picture.width * by)),
            Math.max(1, Math.round(picture.height * by)),
          )
        })
      } catch (error) {
        this.#fail(item, side, error)
      }
    return item.thumb
  }

  /** Looks for a new picture among all old ones. */
  async #find(next: Known, olds: readonly Known[], except: Known | undefined) {
    const own = await this.#thumb(next, 'new')
    if (!own) return
    const ranked: { item: Known; score: number }[] = []
    const best = new Map<Known, number>()
    for (let position = 0; position < 8; position++) {
      const part = new Part(own, position)
      for (const [i, item] of olds.entries()) {
        if (item === except) continue
        if (i % 64 === 63) {
          await nextTurn()
          throwIfAborted(this.#options.signal)
        }
        const thumb = await this.#thumb(item, 'old')
        if (!thumb) continue
        const { score } = part.in(thumb)
        if (score > (best.get(item) ?? similar)) best.set(item, score)
      }
      // Most pictures are not turned. A clear match ends the search.
      if (Math.max(0, ...best.values()) > 0.97) break
    }
    for (const [item, score] of best) ranked.push({ item, score })
    ranked.sort((a, b) => b.score - a.score)
    let second: { item: Known; found: Omit<PictureChange, 'old' | 'new'> } | undefined
    for (const { item } of ranked.slice(0, mostLooks)) {
      throwIfAborted(this.#options.signal)
      const found = await this.#compare(item, next).catch((error) => {
        throwIfAborted(this.#options.signal)
        if (item.failed || next.failed) return
        throw error
      })
      if (!found) continue
      if (found.verdict === 'edited') second ??= { item, found }
      if (found.verdict !== 'edited' && found.verdict !== 'other' && found.verdict !== 'unclear')
        return { item, found }
    }
    return second
  }

  async run(oldInputs: readonly Input[], newInputs: readonly Input[]): Promise<PictureChange[]> {
    const known = (inputs: readonly Input[]) =>
      [...inputs].sort((a, b) => compareNames(a.file, b.file)).map((input): Known => ({ input }))
    const [olds, news] = [known(oldInputs), known(newInputs)]
    if (!olds.length || !news.length)
      throw invalidInput(`The ${olds.length ? 'new' : 'old'} version has no files.`)
    const partners = pairs(olds, news)
    const results = new Map<Known, PictureChange>()
    let completed = 0
    const tell = (file: string) =>
      this.#options.onProgress?.({ completed: completed++, total: news.length, file })
    for (const next of news) {
      await nextTurn()
      throwIfAborted(this.#options.signal)
      const old = partners.get(next)
      if (!old) continue
      tell(next.input.file)
      const names = { old: old.input.file, new: next.input.file }
      if (await this.#identical(old.input, next.input)) {
        if (await this.#readable(next, 'new')) results.set(next, { verdict: 'same', ...names })
        else old.failed = true
        continue
      }
      try {
        results.set(next, { ...names, ...(await this.#compare(old, next)) })
      } catch (error) {
        throwIfAborted(this.#options.signal)
        // Tell which of the two files is the bad one.
        const [one, two] = [await this.#readable(old, 'old'), await this.#readable(next, 'new')]
        if (one && two && !(await this.#thumb(old, 'old'))) continue
        if (one && two && !(await this.#thumb(next, 'new'))) continue
        if (one && two) this.#fail(next, 'new', error)
      }
    }
    await this.#elsewhere(olds, news, partners, results, tell)
    const used = new Set([...results.values()].map((result) => result.old))
    const gone: PictureChange[] = []
    for (const old of olds) {
      if (used.has(old.input.file) || old.failed) continue
      const next = news.find((item) => partners.get(item) === old)
      if (next?.failed || !(await this.#readable(old, 'old'))) continue
      gone.push({ verdict: 'gone', old: old.input.file })
    }
    if (this.#several)
      this.notes.push(
        `${this.#several} files have several pictures or frames. Only the first of each was compared.`,
      )
    return [...results.values(), ...gone].sort((a, b) =>
      compareNames(a.new ?? a.old ?? '', b.new ?? b.old ?? ''),
    )
  }

  /** Looks for pictures that got another name, and for pictures that took the name of another one. */
  async #elsewhere(
    olds: readonly Known[],
    news: readonly Known[],
    partners: ReadonlyMap<Known, Known>,
    results: Map<Known, PictureChange>,
    tell: (file: string) => void,
  ) {
    const present = new Set(
      [...results].filter(([, r]) => r.verdict !== 'other').map(([next]) => partners.get(next)),
    )
    const settled = new Set<Verdict>(['same', 'mirrored', 'turned'])
    for (const next of news) {
      const result = results.get(next)
      if (next.failed || (result && settled.has(result.verdict))) continue
      const partner = partners.get(next)
      if (!partner) tell(next.input.file)
      const match = await this.#find(next, olds, partner)
      if (next.failed) {
        results.delete(next)
        continue
      }
      const name = next.input.file
      if (!match) {
        if (!result) results.set(next, { verdict: 'new', new: name })
        continue
      }
      const { item, found } = match
      const from = item.input.file
      if (partner) {
        // An edited copy of a third picture says less than the pair with the same name.
        if (found.verdict === 'edited') continue
        results.set(next, { verdict: 'other', old: partner.input.file, new: name, was: from })
      } else if (present.has(item)) {
        const { verdict: _verdict, ...rest } = found
        results.set(next, { ...rest, verdict: 'new', new: name, was: from })
      } else {
        const verdict = found.verdict === 'same' ? 'moved' : found.verdict
        results.set(next, { ...found, verdict, old: from, new: name })
        present.add(item)
      }
    }
  }
}

/** Keeps a tiny view of each picture that is read. */
function keeping(picture: Picture, item: Known): Picture {
  return {
    ...picture,
    async read(width, height) {
      const planes = await picture.read(width, height)
      item.thumb ??= thumbOf(reduce(planes, 128))
      return planes
    },
  }
}
