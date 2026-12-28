import { waitForPromise } from '../abort.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { Course, Memory } from './memory.ts'
import {
  before,
  claim,
  Keys,
  makePlan,
  order,
  type Pass,
  type Plan,
  tooManyTiles,
  usesOf,
  valuesOf,
  Work,
} from './plan.ts'
import { blankTile, copyTile, part, pixelBytes, tilesOf } from './tile.ts'
import { clock, nextTurn } from './turn.ts'
import type { Area, EngineImage, EngineValue, Scan, Tile } from './types.ts'

/** A tile in use, and what to give back afterwards: a stored tile or reserved bytes. */
interface Lease {
  readonly tile: Tile
  readonly key?: number
  readonly bytes: number
}
/** Work that several readers may wait for. */
interface Job {
  waiting: number
  readonly stop: AbortController | undefined
  readonly done: Promise<unknown>
}
/** One value of a running plan. */
interface Task {
  readonly value: EngineValue
  /** Requests that need it. When the last one leaves, its work stops. */
  readonly requests: Set<number>
  readonly stop: AbortController | undefined
  scan?: Scan<unknown>
  bytes: number
  /** Bytes beyond the expected ones. */
  grown: number
  over: boolean
}
export interface Request {
  readonly values: readonly EngineValue[]
  readonly signal?: AbortSignal
}

const mib = (bytes: number) => `${Math.ceil(bytes / 2 ** 20).toLocaleString('en-US')} MiB`

/** An error for a job that must not start. It says what helps. `taken` is in use elsewhere. */
export function refusalOf({ refusal }: Plan, limit: number, taken = 0) {
  if (!refusal) return
  const enough = refusal.enough()
  return limitExceeded(
    `This job does not fit into ${mib(limit + taken)} of working memory. ${refusal.problem} Choose a smaller part of the image${enough ? ` or allow about ${mib(enough + taken)} with maxWorkingBytes in "limits"` : ''}.`,
  )
}

/** A request is a value too. It needs its results, and it is finished when they are. */
const requestValue = (
  { values }: Request,
  index: number,
  answer: (values: unknown[]) => void = () => {},
): EngineValue<void> => ({
  key: `request ${index}`,
  name: 'request',
  needs: values,
  block: 0,
  bytes: 0,
  begin: (made) => ({ finish: () => answer([...made]) }),
})

export interface EngineOptions {
  readonly size?: number
  readonly keep?: number
  readonly after?: Work
}

export class Engine {
  // A host without cancellation can still run jobs with no caller signal.
  readonly #canStop = typeof AbortController === 'function' && typeof AbortSignal === 'function'
  readonly memory: Memory
  /** What was really computed. It should equal the work of the plan. */
  readonly work: Work
  readonly #keys: Keys
  readonly #ready = new Map<
    string,
    Pick<Task, 'value' | 'bytes' | 'grown'> & { readonly made: unknown }
  >()
  /** How many unfinished values, requests and views need a value. The last one lets it go. */
  readonly #claims = new Map<string, number>()
  readonly #jobs = new Map<string | number, Job>()
  readonly #running = new Set<Promise<void>>()
  #rested = 0

  /**
   * `size` is about the side of a stored tile. `keep` is for tiles that a later call may use.
   * `after` is what another engine did before with the same sources.
   */
  constructor(limit: number, { size = 256, keep = 0, after }: EngineOptions = {}) {
    this.memory = new Memory(limit, keep)
    this.work = new Work(after)
    this.#keys = new Keys(size)
  }

  /** The complete order of work and what it costs. Nothing is read. */
  plan(requests: readonly Request[]): Plan {
    return this.#plan(requests.map((request, i) => requestValue(request, i)))
  }
  #plan(wanted: readonly EngineValue[]): Plan {
    const problem = tooManyTiles(wanted, this.#ready, this.#keys.size)
    if (problem)
      return {
        passes: [],
        uses: new Map(),
        work: new Work(this.work),
        repeated: 0,
        peakBytes: 0,
        refusal: { problem, enough: () => undefined },
      }
    const passes = order(wanted, this.#ready, this.#keys.size)
    return makePlan(passes, this.memory, this.#claims, this.#keys, this.work)
  }

  /** Share passes while keeping failure and cancellation separate for each request. */
  run(requests: readonly Request[]): Promise<unknown[]>[] {
    if (!this.#canStop && requests.some((request) => request.signal)) {
      const missing = typeof AbortController !== 'function' ? 'AbortController' : 'AbortSignal'
      throw new ImageError('UNSUPPORTED_OPERATION', `Provide ${missing} to cancel the job.`, {
        details: { missing },
      })
    }
    const answers = requests.map(() => Promise.withResolvers<unknown[]>())
    const wanted = requests.map((request, i) => requestValue(request, i, answers[i]?.resolve))
    const plan = this.#plan(wanted)
    const refusal = refusalOf(plan, this.memory.limit)
    if (refusal) for (const { reject } of answers) reject(refusal)
    else {
      const tasks = new Map<string, Task>()
      const serve = (value: EngineValue, request: number) => {
        if (this.#ready.has(value.key)) return
        const task = tasks.get(value.key) ?? {
          value,
          requests: new Set(),
          stop: this.#canStop ? new AbortController() : undefined,
          bytes: 0,
          grown: 0,
          over: false,
        }
        if (task.requests.has(request)) return
        tasks.set(value.key, task)
        task.requests.add(request)
        for (const need of before(value)) serve(need, request)
      }
      wanted.forEach(serve)
      const leave = (request: number, reason: unknown) => {
        answers[request]?.reject(reason)
        for (const { requests: users, stop } of tasks.values())
          if (users.delete(request) && !users.size) stop?.abort(reason)
      }
      const watched = requests.map(({ signal }, i) => {
        const left = () => leave(i, signal?.reason)
        if (signal?.aborted) left()
        signal?.addEventListener('abort', left)
        return () => signal?.removeEventListener('abort', left)
      })
      // Every failure of a step has already reached the requests that need it.
      this.#track(
        this.#follow(plan, tasks, leave).finally(() => {
          for (const forget of watched) forget()
        }),
      )
    }
    return answers.map(({ promise }) => promise)
  }

  /** `idle` waits for this work too. */
  #track<T>(work: Promise<T>) {
    const running = work.then(
      () => {},
      () => {},
    )
    this.#running.add(running)
    running.finally(() => this.#running.delete(running))
    return work
  }

  /** Resolves when no work is left, also after requests that were stopped. */
  async idle() {
    while (this.#running.size) await Promise.all(this.#running)
  }

  async #follow(
    { passes, uses }: Plan,
    tasks: ReadonlyMap<string, Task>,
    leave: (request: number, reason: unknown) => void,
  ) {
    const { memory } = this
    let course = new Course(uses)
    memory.courses.add(course)
    claim(this.#claims, passes)
    /** End the work that nobody wants any more, and find out again when the rest needs its tiles. */
    const settle = (rest: () => readonly Pass[]) => {
      const gone = [...tasks.values()].filter(({ over, requests }) => !over && !requests.size)
      if (!gone.length) return
      for (const task of gone) this.#end(task)
      const wanted = ({ key }: EngineValue) => tasks.get(key)?.over === false
      const left = rest().map(({ scans, derived, steps }) => ({
        scans: scans.filter(wanted),
        derived: derived.filter(wanted),
        steps: steps.filter(({ value }) => wanted(value)),
      }))
      memory.courses.delete(course)
      course = new Course(usesOf(left, memory, this.#keys))
      memory.courses.add(course)
    }
    /** Do a part of the work of one value. A failure goes to every request that needs it. */
    const attempt = async ({ key }: EngineValue, work: (task: Task) => void | Promise<void>) => {
      const task = tasks.get(key)
      if (!task || task.over || !task.requests.size) return
      try {
        await work(task)
      } catch (error) {
        for (const request of [...task.requests]) leave(request, error)
      }
    }
    const begin = (task: Task) => {
      const { value } = task
      memory.reserve(value.bytes)
      task.bytes = value.bytes
      task.scan = value.begin(this.#values(value.needs), (bytes) => {
        memory.grow(bytes)
        task.grown += bytes
      })
    }
    const finish = async (task: Task) => {
      const { value } = task
      const { key } = value
      const made = await task.scan?.finish()
      delete task.scan
      if (!this.#ready.has(key)) {
        this.#ready.set(key, { value, made, bytes: task.bytes, grown: task.grown })
        task.bytes = task.grown = 0
      }
      this.#end(task)
      this.#claim(key, 0)
    }
    for (const [i, { scans, derived, steps }] of passes.entries()) {
      for (const value of scans) await attempt(value, begin)
      for (const [j, { value, area, last }] of steps.entries()) {
        settle(() => [{ scans: [], derived, steps: steps.slice(j) }, ...passes.slice(i + 1)])
        const { image } = value
        if (!image || tasks.get(value.key)?.over !== false) continue
        course.step++
        memory.sweep(true)
        await attempt(value, async (task) => {
          const lease = await this.#read(image, area, task.stop?.signal)
          try {
            await task.scan?.add?.(lease.tile)
          } finally {
            this.#return(lease)
          }
          if (last) await finish(task)
        })
      }
      for (const value of derived) {
        await attempt(value, begin)
        await attempt(value, finish)
      }
    }
    settle(() => [])
    memory.courses.delete(course)
    memory.sweep()
  }

  /** A value is finished or no longer wanted. It lets go of what it needed. */
  #end(task: Task) {
    if (task.over) return
    task.over = true
    task.scan?.stop?.()
    delete task.scan
    this.#free(task)
    for (const { key } of before(task.value)) this.#claim(key, -1)
  }
  #claim(key: string, by: number) {
    const claims = (this.#claims.get(key) ?? 0) + by
    if (claims) return this.#claims.set(key, claims)
    this.#claims.delete(key)
    const ready = this.#ready.get(key)
    this.#free(ready)
    if (ready) ready.value.drop?.(ready.made)
    return this.#ready.delete(key)
  }
  #free({ bytes, grown } = { bytes: 0, grown: 0 }) {
    this.memory.release(bytes)
    this.memory.grow(-grown)
  }
  #values(needs: readonly EngineValue[]) {
    return needs.map(({ key }) => this.#ready.get(key)?.made)
  }

  /** Finished values stay until `release`, so that later work can use them again. */
  hold(values: Iterable<EngineValue>) {
    const keys = [...new Set(Array.from(values, ({ key }) => key))]
    for (const key of keys) this.#claim(key, 1)
    let held = true
    return {
      /** What the finished ones take. */
      bytes: () =>
        keys.reduce((sum, key) => {
          const { bytes = 0, grown = 0 } = this.#ready.get(key) ?? {}
          return sum + bytes + grown
        }, 0),
      release: () => {
        if (held) for (const key of keys) this.#claim(key, -1)
        held = false
      },
    }
  }

  /**
   * Any rectangle of one image, in any order and several at once. The values below the image are
   * made for the first rectangle and stay until `close`.
   */
  view(image: EngineImage) {
    const values = [...valuesOf(image)]
    const held = this.hold(values)
    let open = true
    /** Make the values before the first rectangle. */
    const ready = async (signal?: AbortSignal) => {
      if (!open) throw invalidInput('This view is closed.')
      const missing = values.filter(({ key }) => !this.#ready.has(key))
      if (!missing.length) return
      const key = missing.map((value) => value.key).join('\n')
      await this.#share(key, signal, async (shared) => {
        await this.run([{ values: missing, ...(shared && { signal: shared }) }])[0]
      })
    }
    return {
      ready,
      read: async (area: Area, signal?: AbortSignal): Promise<Tile> => {
        await ready(signal)
        const lease = await this.#track(this.#read(image, area, signal))
        this.#return(lease)
        this.memory.sweep()
        return lease.tile
      },
      close: () => {
        held.release()
        open = false
      },
    }
  }

  /** Several readers can wait for the same work. It stops when the last of them leaves. */
  async #share<T>(
    key: string | number,
    signal: AbortSignal | undefined,
    work: (signal: AbortSignal | undefined) => Promise<T>,
  ): Promise<void> {
    signal?.throwIfAborted()
    let job = this.#jobs.get(key)
    if (!job) {
      const stop = this.#canStop ? new AbortController() : undefined
      const made: Job = { waiting: 0, stop, done: this.#track(work(stop?.signal)) }
      made.done
        .catch(() => {})
        .finally(() => {
          if (this.#jobs.get(key) === made) this.#jobs.delete(key)
        })
      this.#jobs.set(key, made)
      job = made
    }
    job.waiting++
    try {
      await waitForPromise(job.done, signal)
    } finally {
      if (--job.waiting === 0) {
        if (this.#jobs.get(key) === job) this.#jobs.delete(key)
        job.stop?.abort(signal?.reason)
      }
    }
  }

  #return({ key, bytes }: Lease) {
    if (key === undefined) this.memory.release(bytes)
    else this.memory.done(key)
  }

  /** Nobody may write to the tile, because others can use it at the same time. */
  async #read(image: EngineImage, area: Area, signal?: AbortSignal): Promise<Lease> {
    if (!image.keep) return this.#compute(image, area, signal)
    const tiles = tilesOf(image, area, this.#keys.size)
    const [first] = tiles
    if (first && tiles.length === 1) {
      const lease = await this.#take(image, first, signal)
      return { ...lease, tile: part(lease.tile, area) }
    }
    const bytes = area.width * area.height * pixelBytes(image)
    this.memory.reserve(bytes)
    try {
      const tile = blankTile(image, area)
      for (const piece of tiles) {
        const lease = await this.#take(image, piece, signal)
        copyTile(lease.tile, tile)
        this.#return(lease)
      }
      return { tile, bytes }
    } catch (error) {
      this.memory.release(bytes)
      throw error
    }
  }

  async #take(image: EngineImage, area: Area, signal?: AbortSignal): Promise<Lease> {
    const key = this.#keys.tile(image, area)
    const held = this.memory.take(key)
    if (held?.tile) return { tile: held.tile, key, bytes: 0 }
    let made: Tile | undefined
    await this.#share(key, signal, async (shared) => {
      const { tile, bytes } = await this.#compute(image, area, shared)
      this.memory.store(key, tile, bytes)
      made = tile
    })
    const stored = this.memory.take(key)
    if (stored?.tile) return { tile: stored.tile, key, bytes: 0 }
    // Another reader took the room at once. This reader can still use the tile.
    if (made) {
      const bytes = area.width * area.height * pixelBytes(image)
      this.memory.reserve(bytes)
      return { tile: made, bytes }
    }
    return this.#take(image, area, signal)
  }

  async #compute(image: EngineImage, area: Area, signal?: AbortSignal): Promise<Lease> {
    // Let messages in now and then, so that a request to stop is noticed.
    if (clock.now() - this.#rested > 50) {
      await nextTurn()
      this.#rested = clock.now()
    }
    signal?.throwIfAborted()
    const { memory } = this
    const inputs: Lease[] = []
    const values = this.#values(image.values)
    let scratch = 0
    try {
      for (const [i, input] of image.inputs.entries()) {
        const needed = image.needs(area, i, values)
        scratch += needed.width * needed.height * (image.scratch ?? 0)
        inputs.push(
          needed.width && needed.height
            ? await this.#read(input, needed, signal)
            : { tile: blankTile(input, needed), bytes: 0 },
        )
      }
      const pixels = area.width * area.height
      if (!inputs.length) scratch = pixels * (image.scratch ?? 0)
      const bytes = pixels * pixelBytes(image)
      memory.reserve(bytes + scratch)
      try {
        this.work.add(image, area)
        const tiles = inputs.map(({ tile }) => tile)
        const tile = await image.compute(area, tiles, values, signal)
        memory.release(scratch)
        return { tile, bytes }
      } catch (error) {
        memory.release(bytes + scratch)
        throw error
      }
    } finally {
      for (const lease of inputs) this.#return(lease)
    }
  }
}
