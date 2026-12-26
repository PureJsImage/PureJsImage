import { throwIfAborted } from '../abort.ts'
import { nextTurn } from '../engine/turn.ts'
import { comparePictures, type Judgement } from './judge.ts'
import type { Picture } from './read.ts'
import { Part, type Thumb, thumbOf } from './thumb.ts'
import type { ChangeOptions, Found, Verdict } from './types.ts'

/** A picture of one version that can be opened again. Only a tiny view of it stays in memory. */
export interface Item {
  readonly name: string
  /** Opens the picture for as long as `use` runs. */
  open<T>(use: (picture: Picture) => Promise<T>): Promise<T>
  /** True when both have the same bytes, so that nothing has to be decoded. */
  identical?(other: Item): Promise<boolean>
  thumb?: Thumb
  failed?: boolean
}

/** What happened to one picture. */
export interface Outcome<T extends Item> extends Found {
  readonly old?: T
  readonly new?: T
  readonly was?: T
}

/** The most old pictures that are compared in full with one new picture. */
const mostLooks = 3
/** A smaller resemblance of the tiny views does not lead to the same picture. */
const similar = 0.8

/** The verdict for two pictures that belong together, with mirrored and turned ones apart. */
export function verdictOf({ verdict, remarks }: Judgement): Verdict {
  if (verdict !== 'same') return verdict
  return remarks.mirrored ? 'mirrored' : remarks.turned ? 'turned' : 'same'
}

/** The picture itself is unchanged. */
const settled = new Set<Verdict>(['same', 'mirrored', 'turned'])

/** Keeps a tiny view of each picture that is read. */
function keeping(picture: Picture, item: Item): Picture {
  return {
    ...picture,
    async read(width, height) {
      const planes = await picture.read(width, height)
      item.thumb ??= thumbOf(planes)
      return planes
    },
  }
}

/** Compares the pictures of two versions, first by name and then with all the others. */
export class Matcher<T extends Item> {
  readonly #options: ChangeOptions
  readonly failed: { item: T; message: string }[] = []

  constructor(options: ChangeOptions) {
    this.#options = options
  }

  #fail(item: T, error: unknown) {
    throwIfAborted(this.#options.signal)
    if (item.failed) return
    item.failed = true
    const message = error instanceof Error ? error.message : 'Check its format.'
    this.failed.push({ item, message })
  }

  /** Opens a file to see whether it holds a picture. */
  async #readable(item: T) {
    if (item.failed) return false
    try {
      await item.open(async () => {})
      return true
    } catch (error) {
      this.#fail(item, error)
      return false
    }
  }

  /** `placed` is true when the pictures lie on each other. */
  async #compare(old: T, next: T): Promise<{ found: Found; placed: boolean }> {
    return old.open((before) =>
      next.open(async (after) => {
        const judged = await comparePictures(keeping(before, old), keeping(after, next))
        const found: Found = {
          verdict: verdictOf(judged),
          ...(judged.reason ? { reason: judged.reason } : {}),
          ...judged.remarks,
          ...(before.format !== after.format ? { formats: [before.format, after.format] } : {}),
          ...(judged.changes.length ? { changes: judged.changes } : {}),
        }
        return { found, placed: !!judged.matrix }
      }),
    )
  }

  async #thumb(item: T): Promise<Thumb | undefined> {
    if (!item.thumb && !item.failed)
      try {
        await item.open(async (picture) => {
          const by = Math.min(1, 128 / Math.max(picture.width, picture.height))
          await keeping(picture, item).read(
            Math.max(1, Math.round(picture.width * by)),
            Math.max(1, Math.round(picture.height * by)),
          )
        })
      } catch (error) {
        this.#fail(item, error)
      }
    return item.thumb
  }

  /** Looks for a new picture among all old ones. */
  async #find(next: T, olds: readonly T[], except: T | undefined) {
    const own = await this.#thumb(next)
    if (!own) return
    const best = new Map<T, number>()
    for (let position = 0; position < 8; position++) {
      const part = new Part(own, position)
      for (const [i, item] of olds.entries()) {
        if (item === except) continue
        if (i % 64 === 63) {
          await nextTurn()
          throwIfAborted(this.#options.signal)
        }
        const thumb = await this.#thumb(item)
        if (!thumb) continue
        const { score } = part.in(thumb)
        if (score > (best.get(item) ?? similar)) best.set(item, score)
      }
      // Most pictures are not turned. A clear match ends the search.
      if (Math.max(0, ...best.values()) > 0.97) break
    }
    const ranked = [...best].sort(([, a], [, b]) => b - a).slice(0, mostLooks)
    let edited: { item: T; found: Found } | undefined
    let unclear: typeof edited
    for (const [item] of ranked) {
      throwIfAborted(this.#options.signal)
      const compared = await this.#compare(item, next).catch((error) => {
        this.#fail(next, error)
      })
      if (!compared) return
      const { found, placed } = compared
      if (settled.has(found.verdict)) return { item, found }
      if (found.verdict === 'edited') edited ??= { item, found }
      if (found.verdict === 'unclear' && placed) unclear ??= { item, found }
    }
    return edited ?? unclear
  }

  async run(
    olds: readonly T[],
    news: readonly T[],
    partners: ReadonlyMap<T, T>,
  ): Promise<Outcome<T>[]> {
    const results = new Map<T, Outcome<T>>()
    let completed = 0
    const tell = ({ name }: T) =>
      this.#options.onProgress?.({ completed: completed++, total: news.length, file: name })
    for (const next of news) {
      await nextTurn()
      throwIfAborted(this.#options.signal)
      const old = partners.get(next)
      if (!old) continue
      tell(next)
      if (await next.identical?.(old)) {
        if (await this.#readable(next))
          results.set(next, { verdict: 'same', identical: true, old, new: next })
        else old.failed = true
        continue
      }
      try {
        results.set(next, { ...(await this.#compare(old, next)).found, old, new: next })
      } catch (error) {
        throwIfAborted(this.#options.signal)
        // Tell which of the two files is the bad one.
        if ((await this.#readable(old)) && (await this.#readable(next)))
          if ((await this.#thumb(old)) && (await this.#thumb(next))) this.#fail(next, error)
      }
    }
    await this.#elsewhere(olds, news, partners, results, tell)
    const used = new Set([...results.values()].map((result) => result.old))
    const partnerOf = new Map([...partners].map(([next, old]) => [old, next]))
    const gone: Outcome<T>[] = []
    for (const old of olds) {
      if (used.has(old) || old.failed || partnerOf.get(old)?.failed) continue
      if (await this.#readable(old)) gone.push({ verdict: 'gone', old })
    }
    return [...results.values(), ...gone]
  }

  /** Looks for pictures that got another name, and for pictures that took the name of another one. */
  async #elsewhere(
    olds: readonly T[],
    news: readonly T[],
    partners: ReadonlyMap<T, T>,
    results: Map<T, Outcome<T>>,
    tell: (item: T) => void,
  ) {
    const present = new Set<T | undefined>()
    // A certain match takes the old picture before an uncertain one.
    const uncertain: { next: T; item: T; found: Found }[] = []
    for (const [next, { verdict }] of results)
      if (verdict !== 'other') present.add(partners.get(next))
    for (const next of news) {
      const result = results.get(next)
      if (next.failed || (result && settled.has(result.verdict))) continue
      const partner = partners.get(next)
      if (!partner) tell(next)
      const match = await this.#find(next, olds, partner)
      if (next.failed) {
        results.delete(next)
        continue
      }
      if (!match) {
        if (partner?.failed)
          results.set(next, {
            verdict: 'unclear',
            reason: 'The old picture that belongs to this one cannot be read.',
            new: next,
          })
        else if (!result) results.set(next, { verdict: 'new', new: next })
        continue
      }
      const { item, found } = match
      if (partner) {
        // An edited copy of a third picture says less than the pair with the same name.
        if (settled.has(found.verdict))
          results.set(next, { verdict: 'other', old: partner, new: next, was: item })
      } else if (!settled.has(found.verdict)) uncertain.push({ next, item, found })
      else if (present.has(item)) {
        results.set(next, { ...found, verdict: 'new', new: next, was: item })
      } else {
        results.set(next, {
          ...found,
          verdict: found.verdict === 'same' ? 'moved' : found.verdict,
          old: item,
          new: next,
        })
        present.add(item)
      }
    }
    for (const { next, item, found } of uncertain) {
      if (!present.has(item)) results.set(next, { ...found, old: item, new: next })
      else if (found.verdict === 'edited')
        results.set(next, { ...found, verdict: 'new', new: next, was: item })
      else results.set(next, { verdict: 'new', new: next })
      present.add(item)
    }
  }
}
