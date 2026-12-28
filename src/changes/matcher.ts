import { throwIfAborted } from '../abort.ts'
import { nextTurn } from '../engine/turn.ts'
import { checkHost } from '../host-globals.ts'
import type { Gray } from '../locate/features.ts'
import { comparePictures, type Judgement } from './judge.ts'
import type { Picture } from './read.ts'
import { apart, Part, type Resemblance, type Thumb, thumbOf } from './thumb.ts'
import type { ChangeOptions, Found, Verdict } from './types.ts'

/** A picture of one version that can be opened again. Only a tiny view of it stays in memory. */
export interface Item {
  readonly name: string
  /** Opens the picture for as long as `use` runs. */
  open<T>(use: (picture: Picture) => Promise<T>): Promise<T>
  /** True when both have the same bytes, so that nothing has to be decoded. */
  identical?(other: Item): Promise<boolean>
  /** Items of one version with the same number show one picture. */
  readonly stored?: number
  /** A cheap way to a small view, for finding the picture among many. */
  glance?(): Promise<Gray>
  thumb?: Thumb
  failed?: boolean
}

/** What happened to one picture. */
export interface Outcome<T extends Item> extends Found {
  readonly old?: T
  readonly new?: T
  readonly was?: T
  readonly like?: T
}

/** The most old pictures that are compared in full with one new picture. */
const mostLooks = 3
/** A smaller resemblance of the tiny views does not lead to the same picture. */
const similar = 0.8
/** Copies of one picture, such as an icon on each page, differ less in their resemblance. */
const asGood = 0.03
/** Two copies of one photo resemble each other this much in a tiny view. */
const sameLook = 0.95
/** When more of two tiny views differs, they show two pictures. */
const mostApart = 0.1

/** The verdict for two pictures that belong together, with mirrored and turned ones apart. */
export function verdictOf({ verdict, remarks }: Judgement): Verdict {
  if (verdict !== 'same') return verdict
  return remarks.mirrored ? 'mirrored' : remarks.turned ? 'turned' : 'same'
}

/** The picture itself is unchanged. */
const settled = new Set<Verdict>(['same', 'mirrored', 'turned'])

/** Turns are only looked for when nothing is known yet, or when the pictures are files. */
const positions = (item: Item, result: unknown) => (result && item.glance ? 1 : 8)

/** Keeps a tiny view of each picture that is read. */
function keeping(picture: Picture, item: Item): Picture {
  return {
    ...picture,
    async read(width, height, ground) {
      const planes = await picture.read(width, height, ground)
      if (ground === undefined) item.thumb ??= thumbOf(planes)
      return planes
    },
  }
}

export interface Compared {
  readonly found: Found
  /** The pictures lie on each other. */
  readonly placed: boolean
}

/** Compares the pictures of two versions, first by name and then with all the others. */
export class Matcher<T extends Item> {
  readonly #options: ChangeOptions
  /** The answers so far, by the new picture and the old one. */
  readonly #known = new Map<T, Map<T, Compared>>()
  readonly failed: { item: T; message: string }[] = []

  constructor(options: ChangeOptions) {
    this.#options = options
  }

  #fail(item: T, error: unknown) {
    throwIfAborted(this.#options.signal)
    checkHost(error)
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

  /** Takes the small view of a picture, or compares two of them, while they are cheap to read. */
  async prepare(next: T, old?: T) {
    try {
      if (old) await this.#compare(old, next)
      else if (next.glance) next.thumb ??= thumbOf(await next.glance())
    } catch {
      // The real comparison names the file that cannot be read.
      throwIfAborted(this.#options.signal)
    }
  }

  /** The answer for two pictures that were compared before. */
  known(old: T, next: T): Compared | undefined {
    return this.#known.get(next)?.get(old)
  }

  /** The old pictures that show the same as the new one in a tiny view. */
  async alike(next: T, olds: readonly T[]): Promise<T[]> {
    const own = await this.#thumb(next)
    if (!own) return []
    const part = new Part(own, 0)
    const found: T[] = []
    for (const old of olds) {
      const thumb = await this.#thumb(old)
      if (!thumb || !part.canBe(thumb)) continue
      const { score, matrix } = part.in(thumb)
      if (score > sameLook && apart(own, thumb, matrix) < mostApart / 2) found.push(old)
    }
    return found
  }

  async #compare(old: T, next: T): Promise<Compared> {
    const answers = this.#known.get(next) ?? new Map<T, Compared>()
    this.#known.set(next, answers)
    const known = answers.get(old)
    if (known) return known
    const compared = await old.open((before) =>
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
    answers.set(old, compared)
    return compared
  }

  /** True for two items of one version that show the same picture, such as two products. */
  async #isCopy(one: T, two: T) {
    if (one.stored !== undefined && one.stored === two.stored) return true
    try {
      return settled.has((await this.#compare(one, two)).found.verdict)
    } catch (error) {
      throwIfAborted(this.#options.signal)
      checkHost(error)
      return false
    }
  }

  async #thumb(item: T): Promise<Thumb | undefined> {
    if (!item.thumb && !item.failed)
      try {
        if (item.glance) item.thumb = thumbOf(await item.glance())
        else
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

  /** Looks for a picture among those of the other version, and first among those not in `used`. */
  async #find(
    picture: T,
    side: 'old' | 'new',
    others: readonly T[],
    except: T | undefined,
    positions: number,
    used: ReadonlySet<T | undefined>,
  ) {
    const own = await this.#thumb(picture)
    if (!own) return
    const best = new Map<T, Resemblance>()
    for (let position = 0; position < positions; position++) {
      const part = new Part(own, position)
      for (const [i, item] of others.entries()) {
        if (item === except) continue
        if (i % 64 === 63) {
          await nextTurn()
          throwIfAborted(this.#options.signal)
        }
        const thumb = await this.#thumb(item)
        if (!thumb) continue
        const found = part.in(thumb)
        if (found.score > (best.get(item)?.score ?? similar)) best.set(item, found)
      }
      // Most pictures are not turned. A clear match ends the search.
      if ([...best.values()].some(({ score }) => score > 0.97)) break
    }
    // Text pages and plots of one report look alike in a tiny view.
    const copies = [...best].filter(
      ([{ glance, thumb }, { matrix }]) =>
        !glance || !thumb || apart(own, thumb, matrix) < mostApart,
    )
    const rank = ([item, { score }]: (typeof copies)[number]) =>
      score + (used.has(item) ? 0 : asGood)
    const ranked = copies.sort((a, b) => rank(b) - rank(a)).slice(0, mostLooks)
    let edited: { item: T; found: Found } | undefined
    let unclear: typeof edited
    for (const [item] of ranked) {
      throwIfAborted(this.#options.signal)
      const pair = side === 'new' ? ([item, picture] as const) : ([picture, item] as const)
      const compared = await this.#compare(...pair).catch((error) => {
        this.#fail(picture, error)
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
    /** Old pictures that are known to be in the new version too. */
    still: ReadonlySet<T> = new Set(),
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
    await this.#elsewhere(olds, news, partners, results, still, tell)
    await this.#back(olds, news, partners, results, still)
    const used = new Set([...results.values()].map((result) => result.old))
    const partnerOf = new Map([...partners].map(([next, old]) => [old, next]))
    const gone: Outcome<T>[] = []
    for (const old of olds) {
      if (used.has(old) || still.has(old) || old.failed || partnerOf.get(old)?.failed) continue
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
    still: ReadonlySet<T>,
    tell: (item: T) => void,
  ) {
    const present = new Set<T | undefined>(still)
    // A certain match takes the old picture before an uncertain one.
    const uncertain: { next: T; item: T; found: Found }[] = []
    for (const [next, { verdict }] of results)
      if (verdict !== 'other') present.add(partners.get(next))
    for (const next of news) {
      const result = results.get(next)
      if (next.failed || (result && settled.has(result.verdict))) continue
      const partner = partners.get(next)
      if (!partner) tell(next)
      const match = await this.#find(next, 'new', olds, partner, positions(next, result), present)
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
        if (settled.has(found.verdict) && result?.verdict === 'edited')
          results.set(next, { ...result, was: item })
        else if (settled.has(found.verdict))
          results.set(
            next,
            (await this.#isCopy(item, partner))
              ? { ...found, old: partner, new: next }
              : { verdict: 'other', old: partner, new: next, was: item },
          )
        else if (result?.verdict === 'other') results.set(next, { ...result, like: item })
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
      else results.set(next, { verdict: 'new', new: next, like: item })
      present.add(item)
    }
  }

  /**
   * Looks for old pictures among the new ones. The new version can show more of a picture, and among
   * many copies of an icon the search from the other side can take the wrong ones.
   */
  async #back(
    olds: readonly T[],
    news: readonly T[],
    partners: ReadonlyMap<T, T>,
    results: Map<T, Outcome<T>>,
    still: ReadonlySet<T>,
  ) {
    const partnerOf = new Map([...partners].map(([next, old]) => [old, next]))
    const open = ({ verdict, old, new: next }: Outcome<T>) =>
      (verdict === 'other' || verdict === 'unclear') && next && partners.get(next) === old
    const used = new Set([...results.values()].filter((one) => !open(one)).map(({ old }) => old))
    const free = new Set(news.filter((next) => results.get(next)?.verdict === 'new'))
    const taken = new Set(news.filter((next) => !free.has(next)))
    for (const old of olds) {
      if (used.has(old) || still.has(old) || old.failed) continue
      const partner = partnerOf.get(old)
      const result = partner && results.get(partner)
      const others = result?.verdict === 'unclear' ? news : [...free]
      if (!others.length) continue
      await nextTurn()
      throwIfAborted(this.#options.signal)
      const match = await this.#find(old, 'old', others, partner, positions(old, result), taken)
      if (!match || match.found.verdict === 'unclear') continue
      const { item: next, found } = match
      if (free.has(next) && (settled.has(found.verdict) || !results.get(next)?.was)) {
        const verdict = found.verdict === 'same' ? 'moved' : found.verdict
        results.set(next, { ...found, verdict, old, new: next })
        free.delete(next)
        taken.add(next)
      }
      if (partner && result?.verdict === 'unclear' && settled.has(found.verdict))
        results.set(
          partner,
          (await this.#isCopy(next, partner))
            ? { ...found, old, new: partner }
            : { verdict: 'other', old, new: partner },
        )
    }
  }
}
