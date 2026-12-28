import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { blocks } from '../src/blocks/check.ts'
import { Engine, type Request, refusalOf } from '../src/engine/engine.ts'
import { Course, Memory } from '../src/engine/memory.ts'
import { Keys } from '../src/engine/plan.ts'
import { blankTile } from '../src/engine/tile.ts'
import type { Area, EngineImage, EngineValue, Tile } from '../src/engine/types.ts'
import { invalidInput } from '../src/errors.ts'

const width = 150
const height = 130
const plain = {
  width,
  height,
  channels: 1,
  type: 'float64',
  kind: 'values',
  place: { space: 'pixels', x: 0, y: 0, stepX: 1, stepY: 1 },
  keep: true,
  values: [],
} as const

function fill(image: Pick<EngineImage, 'channels' | 'type'>, area: Area, at: Function2) {
  const tile = blankTile(image, area)
  for (let y = 0, i = 0; y < area.height; y++)
    for (let x = 0; x < area.width; x++, i++) tile.data[i] = at(area.x + x, area.y + y)
  return tile
}
type Function2 = (x: number, y: number) => number
const at = ({ x, y, stride, data }: Tile, column: number, row: number) =>
  Number(data[(row - y) * stride + column - x])

/** Numbers that depend on the position, and a list of the areas that were read. */
function source(options: Partial<EngineImage> = {}, fails?: (area: Area) => void) {
  const read: Area[] = []
  const image: EngineImage = {
    ...plain,
    key: 'source',
    name: 'source',
    tile: [32, 32],
    inputs: [],
    needs: (area) => area,
    async compute(area) {
      read.push(area)
      await Promise.resolve()
      fails?.(area)
      return fill(plain, area, (x, y) => ((x * 7 + y * 13) % 101) + y / 8)
    },
    ...options,
  }
  return { image, read }
}

/** The sum of the pixels up to `reach` away. */
function around(input: EngineImage, reach: number, key = `${input.key}/sum ${reach}`): EngineImage {
  const clamp = (value: number, size: number) => Math.min(size, Math.max(0, value))
  return {
    ...plain,
    key,
    name: 'sum',
    inputs: [input],
    needs({ x, y, width: across, height: down }) {
      const left = clamp(x - reach, width)
      const top = clamp(y - reach, height)
      return {
        x: left,
        y: top,
        width: clamp(x + across + reach, width) - left,
        height: clamp(y + down + reach, height) - top,
      }
    },
    compute(area, [tile]) {
      if (!tile) throw invalidInput('No input')
      const right = tile.x + tile.width
      const bottom = tile.y + tile.height
      return fill(plain, area, (x, y) => {
        let sum = 0
        for (let row = Math.max(tile.y, y - reach); row < Math.min(bottom, y + reach + 1); row++)
          for (let column = Math.max(tile.x, x - reach); column < Math.min(right, x + reach + 1); )
            sum += at(tile, column++, row)
        return sum
      })
    },
  }
}

/** A number that changes when any pixel or the order of the tiles changes. */
function digest(
  image: EngineImage,
  { bytes = 1000, needs = [], grows = 0 }: Digest = {},
): EngineValue<string> {
  return {
    key: `${image.key}:digest ${needs.length}`,
    name: 'digest',
    image,
    block: 32,
    bytes,
    needs,
    begin(made, grow) {
      let sum = made.length
      return {
        add({ x, y, width, height, stride, data }) {
          if (grows && !x && !y) grow(grows)
          for (let row = 0; row < height; row++)
            for (let column = 0; column < width; column++)
              sum = (sum * 31 + Number(data[row * stride + column])) % 2147483647
          sum = (sum * 31 + x + y) % 2147483647
        },
        finish: () => `${sum}`,
      }
    },
  }
}
interface Digest {
  readonly bytes?: number
  readonly needs?: readonly EngineValue[]
  readonly grows?: number
}

const megabyte = 2 ** 20
async function answers(engine: Engine, requests: readonly Request[]) {
  const made = await Promise.all(engine.run(requests))
  await engine.idle()
  return made
}
/** Two sums side by side, and one on top of the other. */
function job() {
  const { image, read } = source()
  const small = around(image, 2)
  const requests = [digest(small), digest(around(small, 5)), digest(around(image, 9))]
  return { read, requests: requests.map((value) => ({ values: [value] })) }
}

describe('engine', () => {
  it('is small and knows no block and no file format', () => {
    const root = join(import.meta.dirname, '../src/engine')
    const files = globSync('*.ts', { cwd: root }).map((name) =>
      readFileSync(join(root, name), 'utf8'),
    )
    const text = files.join('\n')
    const formats = 'jpeg jpg png webp tiff gif avif jpegxl heic zarr dicom fits ndpi hdf5 netcdf'
    // A mask is also a kind of image, and memory keeps tiles.
    const own = ['mask', 'keep']
    const names = [...blocks.keys(), ...formats.split(' ')].filter((name) => !own.includes(name))
    expect(text.match(new RegExp(`\\b(?:${names.join('|')})\\b`, 'giu')) ?? []).toEqual([])
    expect(new Set(text.match(/from '[^']+'/gu))).toEqual(
      new Set(
        ['memory', 'plan', 'tile', 'turn', 'types']
          .map((name) => `from './${name}.ts'`)
          .concat(["from '../abort.ts'", "from '../errors.ts'"]),
      ),
    )
    expect(text.split('\n').length).toBeLessThanOrEqual(1350)
  })

  it('does exactly the planned work, with the same results at every tile size and limit', async () => {
    const expected = await answers(new Engine(100 * megabyte), job().requests)
    let repeated = 0
    for (const [limit, size] of [
      [100 * megabyte, 32],
      [300_000, 32],
      [200_000, 32],
      [megabyte, 64],
    ] as const) {
      const { requests, read } = job()
      const engine = new Engine(limit, { size })
      const plan = engine.plan(requests)
      expect(read).toEqual([])
      expect(refusalOf(plan, limit)).toBeUndefined()
      expect(await answers(engine, requests)).toEqual(expected)
      expect(engine.work.pixels).toEqual(plan.work.pixels)
      expect(engine.work.stored).toEqual(plan.work.stored)
      expect(engine.memory.peak).toBe(plan.peakBytes)
      expect(engine.memory.peak).toBeLessThanOrEqual(limit)
      expect([engine.memory.busy, engine.memory.idle]).toEqual([0, 0])
      repeated += plan.repeated
    }
    // The small limits really had to drop tiles.
    expect(repeated).toBeGreaterThan(0)
  })

  it('refuses before it reads, and the limit that it names is enough', async () => {
    const { requests, read } = job()
    const limit = 50_000
    const engine = new Engine(limit, { size: 32 })
    const refusal = refusalOf(engine.plan(requests), limit)
    expect(refusal?.message).toMatch(/does not fit into 1 MiB.*allow about 1 MiB/u)
    const refused = await Promise.allSettled(engine.run(requests))
    expect(refused.map(({ status }) => status)).toEqual(Array(3).fill('rejected'))
    expect(read).toEqual([])
    const enough = engine.plan(requests).refusal?.enough() ?? 0
    expect(refusalOf(new Engine(enough, { size: 32 }).plan(requests), enough)).toBeUndefined()
    // More memory never brings the refusal back.
    let passed = false
    for (let bytes = limit; bytes < megabyte; bytes *= 1.05) {
      const { refusal } = new Engine(bytes, { size: 32 }).plan(requests)
      if (passed) expect(refusal, `${bytes} bytes`).toBeUndefined()
      passed ||= !refusal
    }
    expect(passed).toBe(true)
  })

  it('counts every start of a file that can only be decoded from top to bottom', async () => {
    const rows = { tile: [width, 8], forward: true } as const
    const { image } = source(rows)
    const upside = digest({ ...around(image, 0), key: 'upside', needs: (area) => turned(area) })
    const enough = new Engine(8 * megabyte, { size: 32 })
    const { stored } = enough.plan([{ values: [upside] }]).work
    await answers(enough, [{ values: [upside] }])
    // It asks for the last rows first. Every row of tiles above starts at the top again.
    expect(enough.work.stored).toEqual({ source: { tiles: 17 + 12 + 8 + 4, starts: 4 } })
    expect(stored).toEqual(enough.work.stored)
    // The next job finds the decoder below the first rows, and goes on from there.
    const next = new Engine(8 * megabyte, { size: 32, after: enough.work })
    const planned = next.plan([{ values: [upside] }]).work.stored
    await answers(next, [{ values: [upside] }])
    expect(next.work.stored).toEqual({ source: { tiles: 41 - 4, starts: 3 } })
    expect(planned).toEqual(next.work.stored)
    // Rows that are passed over are decoded too.
    const low: Area = { x: 0, y: 64, width, height: 32 }
    const view = new Engine(megabyte, { size: 32 })
    await view.view(image).read(low)
    expect(view.work.stored).toEqual({ source: { tiles: 12, starts: 1 } })
  })

  it('stops only the work that nobody waits for', async () => {
    const { image, read } = source()
    const { image: broken } = source({ key: 'broken' }, ({ y }) => {
      if (y >= 64) throw invalidInput('Bad tile')
    })
    const stop = new AbortController()
    const shared = around(image, 3)
    const slow: EngineImage = {
      ...around(shared, 4),
      key: 'slow',
      name: 'slow',
      compute(area) {
        if (area.y >= 32) stop.abort(Error('Enough'))
        return blankTile(plain, area)
      },
    }
    const engine = new Engine(8 * megabyte, { size: 32 })
    const good = digest(shared)
    const running = engine.run([
      { values: [good] },
      { values: [good, digest(around(broken, 1))] },
      { values: [good, digest(slow)], signal: stop.signal },
    ])
    const results = await Promise.allSettled(running)
    await engine.idle()
    // Nothing is read twice, also after the other requests have gone.
    expect(read).toHaveLength(25)
    const alone = await answers(new Engine(8 * megabyte), [{ values: [good] }])
    expect(results[0]).toEqual({ status: 'fulfilled', value: alone[0] })
    expect(results[1]).toMatchObject({ reason: { message: 'Bad tile' } })
    expect(results[2]).toMatchObject({ reason: { message: 'Enough' } })
    expect(engine.work.pixels.slow).toBeLessThan((width * height) / 2)
    expect([engine.memory.busy, engine.memory.idle]).toEqual([0, 0])
  })

  it('lets a value go when its last user is finished', async () => {
    const { image } = source()
    const steps: EngineValue<string>[] = []
    for (let i = 0; i < 4; i++) {
      const previous = steps.at(-1)
      const next = digest(around(image, 1, `step ${i}`), {
        bytes: megabyte,
        needs: previous ? [previous] : [],
      })
      steps.push(next)
    }
    const engine = new Engine(4 * megabyte, { size: 32 })
    const plan = engine.plan([{ values: steps.slice(-1) }])
    await answers(engine, [{ values: steps.slice(-1) }])
    // Two values are alive at once, and never four.
    expect(engine.memory.peak).toBe(plan.peakBytes)
    expect(plan.peakBytes).toBeLessThan(3 * megabyte)
    expect(engine.memory.busy).toBe(0)
  })

  it('keeps to the plan when a result turns out larger than expected', async () => {
    const { image } = source()
    const requests = (grows: number) => [
      { values: [digest(around(image, 5), { grows })] },
      { values: [digest(around(image, 9))] },
    ]
    const expected = await answers(new Engine(200_000, { size: 32 }), requests(0))
    const engine = new Engine(200_000, { size: 32 })
    const plan = engine.plan(requests(20_000))
    expect(await answers(engine, requests(20_000))).toEqual(expected)
    expect(engine.work.pixels).toEqual(plan.work.pixels)
    expect(engine.memory.busy).toBe(0)
    const [large, other] = await Promise.allSettled(
      new Engine(200_000, { size: 32 }).run(requests(megabyte)),
    )
    expect(large).toMatchObject({ reason: { code: 'LIMIT_EXCEEDED' } })
    expect(other).toEqual({ status: 'fulfilled', value: expected[1] })
  })

  it('shows any rectangle, and readers of the same place share the work', async () => {
    const { image, read } = source()
    const level = digest(image)
    const picture: EngineImage = { ...around(image, 5), values: [level] }
    const engine = new Engine(8 * megabyte, { size: 32, keep: megabyte })
    const view = engine.view(picture)
    const area = { x: 45, y: 50, width: 40, height: 25 }
    const gone = new AbortController()
    const lost = view.read(area, gone.signal)
    const reads = [view.read(area), view.read({ x: 60, y: 45, width: 10, height: 10 })]
    gone.abort(Error('Moved on'))
    await expect(lost).rejects.toThrow('Moved on')
    const [first, second] = await Promise.all(reads)
    expect(first && at(first, 62, 52)).toBe(second && at(second, 62, 52))
    expect(read).toHaveLength(new Set(read.map(({ x, y }) => `${x} ${y}`)).size)
    const seen = read.length
    await view.read(area)
    expect(read).toHaveLength(seen)
    expect(engine.memory.busy).toBe(level.bytes)
    view.close()
    expect(engine.memory.busy).toBe(0)
    expect(engine.memory.idle).toBeLessThanOrEqual(megabyte)
    await expect(view.read(area)).rejects.toThrow('closed')
  })
})

const turned = ({ y, ...area }: Area): Area => ({ ...area, y: height - y - area.height })

it('drops the tile that is needed last, also among many tiles', () => {
  // Two passes over all tiles, and half of them fit. A search through every tile took 20 seconds.
  const count = 32_000
  const memory = new Memory((count / 2) * (8 / 7))
  const course = new Course(
    new Map(Array.from({ length: count }, (_, i) => [i, [i + 1, count + i + 1]])),
  )
  memory.courses.add(course)
  const kept: number[] = []
  const start = performance.now()
  for (let pass = 0; pass < 2; pass++)
    for (let key = 0; key < count; key++) {
      course.step++
      memory.sweep(true)
      if (memory.take(key)) {
        if (pass) kept.push(key)
      } else {
        memory.reserve(1)
        memory.store(key, undefined, 1)
        memory.take(key)
      }
      memory.done(key)
    }
  // The first tiles come round first, so they stayed.
  expect(kept.length).toBeGreaterThan(count / 2 - 3)
  expect(kept[0]).toBe(0)
  expect(kept[1000]).toBe(1000)
  expect(performance.now() - start).toBeLessThan(5000)
})

it('gives every tile its own number, also in a very wide image', () => {
  const { image: narrow } = source()
  const wide = { ...narrow, key: 'wide', width: 2 ** 29 }
  const keys = new Keys(32)
  const tile = (image: EngineImage, x: number, y: number) =>
    keys.tile(image, { x, y, width: 32, height: 32 })
  const last = 2 ** 29 - 32
  const found = [
    ...[tile(wide, 0, 0), tile(wide, 2 ** 23, 0), tile(wide, last, 0)],
    ...[tile(wide, 0, 32), tile(wide, last, 128), tile(narrow, 0, 0), tile(narrow, 128, 128)],
  ]
  expect(new Set(found).size).toBe(found.length)
})

it('refuses more tiles than it can plan, and counts a shared input once', () => {
  const at = (width: number, height: number) => source({ width, height }).image
  const plan = (image: EngineImage) => {
    const engine = new Engine(2 ** 30, { size: 32 })
    return refusalOf(engine.plan([{ values: [digest(image)] }]), 2 ** 30)?.message
  }
  const start = performance.now()
  expect(plan(at(2 ** 29, 32))).toMatch(/reads 16,777,216 tiles, and one job can read 524,288\./u)
  let image = at(320, 320)
  for (let i = 0; i < 12; i++) {
    const input = image
    image = { ...input, key: `${i}`, inputs: [input, input] }
  }
  expect(plan(image)).toBeUndefined()
  expect(performance.now() - start).toBeLessThan(2000)
})

it.each(['AbortController', 'AbortSignal'])(
  'requires %s only for a cancellable request',
  async (missing) => {
    const { signal } = new AbortController()
    vi.stubGlobal(missing, undefined)
    try {
      const engine = new Engine(megabyte)
      expect(() => engine.run([{ values: [], signal }])).toThrow(
        expect.objectContaining({
          code: 'UNSUPPORTED_OPERATION',
          details: { missing },
        }),
      )
      expect(await Promise.all(engine.run([{ values: [] }]))).toEqual([[]])
    } finally {
      vi.unstubAllGlobals()
    }
  },
)
