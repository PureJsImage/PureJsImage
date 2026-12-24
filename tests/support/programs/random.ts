import type { BlockParameter } from '../../../src/blocks/definitions.ts'
import { ImageError } from '../../../src/errors.ts'
import { type CropOptions, rotationDimensions } from '../../../src/pipeline.ts'
import type {
  Answer,
  Engine,
  EngineOptions,
  Json,
  Pixels,
  Request,
  TestBlock,
  TestInput,
} from './engine.ts'
import { counted } from './files.ts'

/**
 * Builds valid programs from the block descriptions and checks rules that need no reference answer.
 * It proves that an engine agrees with itself. It does not prove that the answers are right.
 */
export interface RandomFile {
  readonly id: string
  readonly input: TestInput
  readonly open: Json
  /** Size at full resolution. */
  readonly width: number
  readonly height: number
  /** Red, green and blue, so that a step may leave `component` out. */
  readonly color: boolean
}

/** Everything that decides one test, so that it can be repeated from its JSON. */
export interface Case {
  readonly file: string
  readonly open: Json
  readonly steps: readonly Json[]
  readonly tiles: readonly number[]
  /** Corner and size of a part of the result, as shares of its width and height. */
  readonly part: readonly [x: number, y: number, width: number, height: number]
  /** The smallest memory limit, in bytes. The others are larger. */
  readonly memory: number
}

export interface Failure extends Case {
  readonly rule: RuleName
  readonly detail: string
}

export type Random = () => number

/** mulberry32. Equal seeds give equal programs on every machine. */
export function seeded(seed: number): Random {
  let state = seed | 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
/** A seed for one file, so that a new file does not change the programs of the others. */
export const seedOf = (id: string, seed: number) =>
  [...id].reduce((hash, letter) => Math.imul(hash ^ letter.charCodeAt(0), 16777619), seed ^ 0x811c)

export const whole = (random: Random, low: number, high: number) =>
  low + Math.floor(random() * (high - low + 1))
const pick = <T>(random: Random, list: readonly T[]): T => {
  const item = list[whole(random, 0, list.length - 1)]
  if (item === undefined) throw Error('Nothing to choose from')
  return item
}

const blockName = (step: Json) => Object.keys(step).find((key) => key !== 'name') ?? ''
const share = (random: Random) => Math.floor(random() * 1000) / 1000

const isObject = (value: Json[string] | undefined): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const parametersOf = (step: Json): Json => {
  const value = step[blockName(step)]
  return isObject(value) ? value : {}
}
const descriptionOf = ({ blocks }: Engine, step: Json) =>
  blocks.find(({ name }) => name === blockName(step))
const wanted = (engine: Engine, steps: readonly Json[]): Request['want'] => {
  const last = steps.at(-1)
  return last && descriptionOf(engine, last)?.gives === 'table' ? 'table' : 'pixels'
}

const refusal = (error: unknown) =>
  error instanceof ImageError && error.code === 'LIMIT_EXCEEDED' ? 'limit' : undefined
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

// ---------------------------------------------------------------------------------- the rules

const same = (a: number, b: number) => a === b || (Number.isNaN(a) && Number.isNaN(b))

/** Compare `a` with `b`, or with the part of `b` that starts at `left, top`. */
function pixelDifference(a: Pixels, b: Pixels, left = 0, top = 0, part = false) {
  if (!part && (a.width !== b.width || a.height !== b.height))
    return `size ${a.width} x ${a.height} against ${b.width} x ${b.height}`
  if (a.components !== b.components) return `${a.components} components against ${b.components}`
  const n = a.components
  let count = 0
  let sum = 0
  let largest = 0
  let first = ''
  for (let y = 0; y < a.height; y++)
    for (let x = 0; x < a.width; x++)
      for (let c = 0; c < n; c++) {
        const p = Number(a.data[(y * a.width + x) * n + c])
        const q = Number(b.data[((y + top) * b.width + x + left) * n + c])
        if (same(p, q)) continue
        if (!count++) first = `${p} against ${q} at ${x}, ${y}`
        const difference = p - q
        if (!Number.isFinite(difference)) continue
        sum += difference
        if (Math.abs(difference) > Math.abs(largest)) largest = difference
      }
  return count
    ? `${count} of ${a.width * a.height * n} samples differ, first ${first}, mean signed ${(sum / count).toPrecision(3)}, largest ${largest.toPrecision(3)}`
    : ''
}

function rowDifference(
  got: readonly Readonly<Record<string, number>>[],
  want: readonly Readonly<Record<string, number>>[],
) {
  if (got.length !== want.length) return `${got.length} rows against ${want.length}`
  for (const [index, row] of want.entries())
    for (const [name, value] of Object.entries(row)) {
      const other = got[index]?.[name] ?? Number.NaN
      // Sums over other tiles may round differently in the last digits.
      if (!same(other, value) && !(Math.abs(other - value) <= 1e-9 * Math.max(1, Math.abs(value))))
        return `${name} of row ${index} is ${other} against ${value}`
    }
  return ''
}

function upsideDown(pixels: Pixels): Pixels {
  const { width, height, components, data } = pixels
  const row = width * components
  const turned = Array.from(
    data,
    (_, i) => data[(height - 1 - Math.floor(i / row)) * row + (i % row)] ?? 0,
  )
  return { ...pixels, data: turned }
}

function difference(got: Answer | undefined, want: Answer | undefined) {
  if (!got || !want) return 'no result'
  if (got.result.kind === 'pixels' && want.result.kind === 'pixels')
    return pixelDifference(got.result, want.result)
  if (got.result.kind === 'table' && want.result.kind === 'table')
    return rowDifference(got.result.rows, want.result.rows)
  return 'another kind of result'
}

const kib = 1024
const mib = kib * kib

interface Trial {
  readonly engine: Engine
  readonly file: RandomFile
  readonly test: Case
  readonly alone: Answer
  readonly request: Request
  run(requests: readonly Request[], options?: EngineOptions): ReturnType<Engine['run']>
  one(request: Request, options?: EngineOptions): Promise<Answer>
}

/** Each rule returns an empty text when it holds, and what is wrong when it does not. */
const rules = {
  /** The result is the same with any tile size. */
  async tiles({ test, one, request, alone }) {
    for (const tile of test.tiles) {
      const found = difference(await one(request, { tile }), alone)
      if (found) return `Tile size ${tile}: ${found}`
    }
    return ''
  },

  /** A part of the result equals the same part of the whole result. */
  async part({ test, one, request, alone }) {
    const { result } = alone
    const { steps, open } = request
    const last = steps.at(-1)
    if (result.kind === 'table') {
      // An object fits in its own box, so it must be found there again.
      // `keep` and `expect` need the table of the step before them, and a region has none.
      if (last && ['keep', 'expect'].includes(blockName(last))) return ''
      const row = result.rows[Math.floor(test.part[0] * result.rows.length)]
      if (!row || !last || !('area' in row)) return ''
      const { x = 0, y = 0, width = 0, height = 0 } = row
      // Alone in its box, it has another number.
      const { label: _, ...measured } = row
      const box = [...steps.slice(0, -1), { region: { x, y, width, height } }, last]
      const { result: inside } = await one({ open, steps: box, want: 'table' })
      const found =
        inside.kind === 'table' && inside.rows.some((o) => !rowDifference([o], [measured]))
      return found ? '' : `The object ${JSON.stringify(row)} is not found inside its own box`
    }
    const covered = coveredArea(test)
    const turned = covered && turnedBy(test, { x: 0, y: 0, ...sizeOf(covered) }, covered)
    if (!covered || result.width !== turned?.width || result.height !== turned.height) return ''
    // Two equal flips change nothing, except that a map stored from south to north is turned first.
    const flips = steps.some((step) =>
      ['flip', 'rotate', 'text', 'scaleBar', 'merge', 'overlay'].includes(blockName(step)),
    )
    const flip = { flip: { direction: 'horizontal' } }
    let upward = false
    if (flips) {
      const region = { region: { ...covered } }
      const stored = await one({ open, steps: [region], want: 'pixels' })
      const north = await one({ open, steps: [region, flip, flip], want: 'pixels' })
      // The axis still changes direction when every row has the same values.
      upward =
        stored.result.kind === 'pixels' &&
        north.result.kind === 'pixels' &&
        (stored.result.backwards !== north.result.backwards || difference(north, stored) !== '')
    }
    const [fx, fy, fw, fh] = test.part
    const width = Math.max(1, Math.ceil(fw * covered.width))
    const height = Math.max(1, Math.ceil(fh * covered.height))
    const left = Math.floor(fx * (covered.width - width + 1))
    const top = Math.floor(fy * (covered.height - height + 1))
    const region = { x: covered.x + left, y: covered.y + top, width, height }
    const { result: part } = await one({ open, steps: [...steps, { region }], want: 'pixels' })
    const from = upward ? covered.height - top - height : top
    const box = turnedBy(test, { x: left, y: from, width, height }, covered)
    if (part.kind !== 'pixels' || part.width !== box?.width || part.height !== box.height)
      return `The part ${JSON.stringify(region)} has another size`
    const found = pixelDifference(part, result, box.x, box.y, true)
    return found && `The part ${JSON.stringify(region)}: ${found}`
  },

  /** `open.region` reads the same pixels as a first `region` step. */
  async open({ test, one, request, alone }) {
    const [first, ...rest] = request.steps
    if (!first || blockName(first) !== 'region' || 'region' in test.open) return ''
    // A later step can use the region by its name.
    if ('name' in first && JSON.stringify(rest).includes(JSON.stringify(first.name))) return ''
    // A second image starts from the opened image, so it would be smaller or have other neighbours.
    if (/"steps"|"match(?:Color)?"/u.test(JSON.stringify(rest))) return ''
    const open = { ...request.open, region: parametersOf(first) }
    return difference(await one({ ...request, open, steps: rest }), alone)
  },

  /** The largest level of a view equals the result, when the view says that it is exact. */
  async view({ engine, file, test, request, alone }) {
    if (alone.result.kind !== 'pixels') return ''
    const { exact, pixels } = await engine.view(file.input, request, {
      tile: Math.max(64, ...test.tiles),
    })
    if (!exact) return ''
    // A view draws a map with its northern row first.
    const turned = pixels.backwards !== alone.result.backwards
    return pixelDifference(turned ? upsideDown(pixels) : pixels, alone.result)
  },

  /** A program saved as JSON gives the same result. */
  async saved({ one, request, alone }) {
    const { open, steps }: Answer['saved'] = JSON.parse(JSON.stringify(alone.saved))
    return difference(await one({ ...request, open, steps }), alone)
  },

  /** A limit gives the same result or an error, and more memory never brings the error back. */
  async memory({ test, one, request, alone }) {
    let passed = 0
    for (const factor of [1, 1.04, 4]) {
      const maxWorkingBytes = Math.round(test.memory * factor)
      try {
        const found = difference(await one(request, { maxWorkingBytes }), alone)
        if (found) return `Limit of ${maxWorkingBytes} bytes: ${found}`
        passed = maxWorkingBytes
      } catch (error) {
        if (!refusal(error)) throw error
        if (passed) return `It runs with ${passed} bytes and fails with ${maxWorkingBytes}`
      }
    }
    return ''
  },

  /** Results asked for together equal the same results asked for alone. */
  async together({ engine, run, one, request, alone }) {
    const before = [...request.steps.keys()]
      .map((count) => request.steps.slice(0, count))
      .filter((steps) => wanted(engine, steps) === 'pixels')
      .slice(-2)
      .map((steps): Request => ({ ...request, steps, want: 'pixels' }))
    const { answers } = await run([request, ...before, request])
    const found = difference(answers[0], alone) || difference(answers.at(-1), alone)
    if (found) return found
    for (const [index, earlier] of before.entries()) {
      const other = difference(answers[index + 1], await one(earlier))
      if (other) return `The image after ${earlier.steps.length} steps: ${other}`
    }
    return ''
  },

  /** Reading stays within three times the size of the file. */
  async reads({ engine, file, request }) {
    const { data, name } = file.input
    if (!(data instanceof Uint8Array)) return ''
    const source = counted(data)
    await engine.run({ ...file.input, name, data: source }, [request])
    // A small file is mostly headers, and those are read again for each kind of file.
    return source.bytes <= 3 * source.size + 256 * kib
      ? ''
      : `Read ${source.bytes} bytes of a file with ${source.size}`
  },

  /** The areas of all objects add up to the marked pixels. */
  async areas({ one, request, alone }) {
    const last = request.steps.at(-1)
    const { result } = alone
    if (!last || blockName(last) !== 'objects' || result.kind !== 'table') return ''
    if ('component' in parametersOf(last)) return ''
    const before = request.steps.slice(0, -1)
    if (blockName(before.at(-1) ?? {}) !== 'threshold') return ''
    // The table counts full-resolution pixels, and the scale of a resized image is not whole.
    if (before.some((step) => blockName(step) === 'resize')) return ''
    const { result: mask } = await one({ ...request, steps: before, want: 'pixels' })
    if (mask.kind !== 'pixels') return 'no mask'
    let marked = 0
    for (let i = 0; i < mask.data.length; i++) if (Number(mask.data[i])) marked++
    const scale = pixelsUnderOne(request.open)
    const total = result.rows.reduce((sum, row) => sum + (row.area ?? 0), 0)
    return Math.abs(total - marked * scale) <= 1e-9 * total
      ? ''
      : `The areas add up to ${total}, but ${marked * scale} pixels are marked`
  },
} satisfies Record<string, (trial: Trial) => Promise<string>>

export type RuleName = keyof typeof rules
export const ruleNames = Object.keys(rules) as readonly RuleName[]

/** Full-resolution pixels under one pixel. The test files halve their size at each level. */
const pixelsUnderOne = ({ level }: Json) => 4 ** (typeof level === 'number' ? level : 0)

const rectangle = (value: Json): CropOptions => ({
  x: Number(value.x),
  y: Number(value.y),
  width: Number(value.width),
  height: Number(value.height),
})

/** Steps that find a page in the image and give it a grid of its own. */
const pageGrid = ['rectify', 'straighten']

/** The full-resolution rectangle that a program without `resize` covers. */
function coveredArea({ open, steps }: Case) {
  // At a level the edges fall between pixels. `tiles` covers those cases.
  if (open.level || steps.some((step) => blockName(step) === 'montage')) return
  if (steps.some((step) => pageGrid.includes(blockName(step)))) return
  // Positions count other pixels after a turn by any other angle.
  if (steps.some((step) => blockName(step) === 'rotate' && Number(parametersOf(step).degrees) % 90))
    return
  const regions = steps.filter((step) => blockName(step) === 'region')
  const last = regions.at(-1) ?? ('region' in open ? { region: open.region ?? null } : undefined)
  return last && rectangle(parametersOf(last))
}

const sizeOf = ({ width, height }: CropOptions) => ({ width, height })

/** Where a rectangle of the covered area lies after every flip and every quarter turn. */
function turnedBy({ steps }: Case, area: CropOptions, covered: CropOptions) {
  let { x, y, width, height } = area
  let [across, down] = [covered.width, covered.height]
  const quarter = () => {
    ;[x, y, width, height] = [down - y - height, x, height, width]
    ;[across, down] = [down, across]
  }
  for (const step of steps) {
    const { direction, degrees } = parametersOf(step)
    if (blockName(step) === 'flip') {
      if (direction === 'horizontal') x = across - x - width
      else y = down - y - height
    }
    if (blockName(step) !== 'rotate') continue
    for (let turns = (Number(degrees) / 90 + 4) % 4; turns > 0; turns--) quarter()
  }
  return { x, y, width, height }
}

/** Run the program alone, then check rules. The result names each rule that fails and why. */
async function judge(
  engine: Engine,
  file: RandomFile,
  test: Case,
  names: readonly RuleName[],
): Promise<readonly Failure[]> {
  // The plan says how much work is done, for every run of every rule.
  const run: Trial['run'] = async (requests, options) => {
    const result = await engine.run(file.input, requests, options)
    if (result.work) {
      const { planned, real } = result.work
      const [expected, done] = [JSON.stringify(planned), JSON.stringify(real)]
      // Only the pictures tell whether compare needs a copy at the size of the smaller one.
      const aligned = requests.some(({ steps }) => JSON.stringify(steps).includes('"align":"auto"'))
      const less = Object.entries(real).every(([name, count]) => count <= (planned[name] ?? 0))
      if (expected !== done && !(aligned && less))
        throw Error(`Planned ${expected}, but did ${done} with ${JSON.stringify(options ?? {})}`)
    }
    return result
  }
  const one: Trial['one'] = async (request, options) => {
    const answer = (await run([request], options)).answers[0]
    if (!answer) throw Error('The engine gave no answer')
    return answer
  }
  const request = { open: test.open, steps: test.steps, want: wanted(engine, test.steps) }
  const failures: Failure[] = []
  let alone: Answer
  try {
    alone = await one(request)
  } catch (error) {
    if (refusal(error)) return []
    return names.map((rule) => ({ ...test, rule, detail: `It does not run: ${message(error)}` }))
  }
  for (const rule of names) {
    let detail = ''
    try {
      detail = await rules[rule]({ engine, file, test, alone, request, run, one })
    } catch (error) {
      detail = `It failed: ${message(error)}`
    }
    if (detail) failures.push({ ...test, rule, detail })
  }
  return failures
}

// ------------------------------------------------------------------------------- the programs

/** What a value may depend on. */
interface Draft {
  readonly random: Random
  readonly file: RandomFile
  /** The widest range for a parameter. */
  readonly largest: number
  /** The part of the image that is left, in full-resolution pixels. */
  readonly area: CropOptions
  readonly names: readonly string[]
  /** The steps that give another image the size of this one. */
  readonly grid: readonly Json[]
  /** The image that the next step receives. */
  samples(): Promise<Pixels>
}

/** The sample that lies at a share of all samples, for thresholds that mark some pixels. */
async function quantile({ random, samples }: Draft, { component }: Json) {
  const { data, components } = await samples()
  const values: number[] = []
  for (let at = Number(component ?? 0); at < data.length; at += components) {
    const value = Number(data[at])
    if (Number.isFinite(value)) values.push(value)
  }
  values.sort((a, b) => a - b)
  return values[Math.floor((0.02 + 0.96 * random()) * values.length)] ?? 0
}

const level = async (draft: Draft, values: Json) => {
  const { random } = draft
  if (random() < 0.6) return quantile(draft, values)
  return pick(random, ['otsu', 'li', { deviations: whole(random, 0, 4) }])
}

/** What a second image holds is decided by its last step. */
const lastBlock = (other: Json[string] | undefined) => {
  const steps = isObject(other) && Array.isArray(other.steps) ? other.steps : []
  const last = steps.at(-1)
  return isObject(last) ? blockName(last) : ''
}

/** The first color of merge is the image before it, and the others start from the source. */
const light = async ({ names, grid, file: { color } }: Draft, values: Json) =>
  Object.keys(values).length
    ? { steps: [...grid, color ? { gray: {} } : { component: { index: 0 } }] }
    : names.at(-1)

/**
 * Values that a range cannot describe, by parameter name. A new block needs an entry here only
 * when its parameter has no range, no list, no default and no value in the example.
 */
const special: Readonly<
  Record<string, (draft: Draft, values: Json, block: string) => Promise<Json[string] | undefined>>
> = {
  async component({ random, file, samples }) {
    const { components } = await samples()
    if (components === 1 || (components > 2 && file.color && random() < 0.6)) return undefined
    return whole(random, 0, components - 1)
  },
  above: level,
  // With two levels, everything between a number and the largest sample is marked.
  below: async (draft, values) =>
    values.above === undefined
      ? level(draft, values)
      : typeof values.above === 'number'
        ? values.above + Math.abs(await quantile(draft, values)) + 1
        : Number.MAX_VALUE,
  on: async ({ random, names }) => pick(random, ['source', ...names]),
  color: async ({ random }, { with: other }) =>
    other === undefined || lastBlock(other) === 'threshold'
      ? pick(random, ['#00ff00', '#FF8000', '#102030'])
      : undefined,
  palette: async ({ random }, { with: other }) =>
    lastBlock(other) === 'blur' ? pick(random, ['viridis', 'grayscale']) : undefined,
  range: async (draft, { with: other }) =>
    lastBlock(other) === 'blur' && draft.random() < 0.5
      ? { [pick(draft.random, ['min', 'max'])]: await quantile(draft, {}) }
      : undefined,
  area: async ({ random }) => ({
    min: whole(random, 0, 60),
    ...(random() < 0.3 ? { max: 900 } : {}),
  }),
  // It belongs to the cells of a size, and a surface has none.
  percentile: async ({ random }, { surface }) =>
    surface === undefined ? whole(random, 0, 100) : undefined,
  with: async (draft, _values, block) => second[block]?.(draft),
  measure: async ({ random, grid, file: { color } }) =>
    random() < 0.4
      ? undefined
      : color
        ? grid.length
          ? { steps: grid }
          : 'source'
        : { steps: [...grid, { blur: { sigma: 1.5, component: 0 } }] },
  degrees: async ({ random }) => pick(random, [90, 180, 270, -90, 31, -7.5]),
  // The program must pass. The rules compare results, not failures.
  rows: async () => ({ min: 0 }),
  marked: async () => ({ min: 0, max: 100 }),
  ...Object.fromEntries(
    ['red', 'green', 'blue', 'cyan', 'magenta', 'yellow', 'gray'].map((key) => [key, light]),
  ),
  ranges: async (draft, values) => {
    const { random } = draft
    const [color] = Object.keys(values)
    if (!color || random() < 0.5) return undefined
    const low = await quantile(draft, {})
    return { [color]: pick(random, [{ min: low }, { min: low, max: low + 50 }]) }
  },
  formula: async ({ random }, { with: others }) =>
    others === undefined
      ? pick(random, ['image / 7 - 1', 'pow(abs(image), 0.5)', 'max(image, 3) * image'])
      : pick(random, ['image - b * 0.5', '(image - b) / (image + b)', 'min(b, image)']),
}

/** Replay geometry in order so the second image covers the same pixels. */
const geometry = ['resize', 'rotate', 'flip', ...pageGrid]
export const gridOf = (steps: readonly Json[]) =>
  steps.some((step) => geometry.includes(blockName(step)))
    ? steps
        .filter((step) => ['region', ...geometry].includes(blockName(step)))
        .map(({ name: _, ...step }) => step)
    : []

/** A second image for the parameter `with` of each block. It covers at least the working area. */
const second: Readonly<Record<string, (draft: Draft) => Json[string] | undefined>> = {
  match: ({ random, names }) => pick(random, ['source', ...names]),
  compare: () => 'source',
  matchColor: () => 'source',
  overlay({ random, grid, file: { color } }) {
    const one = color ? {} : { component: 0 }
    const mask = { threshold: { above: 'otsu', ...one } }
    const steps = pick(random, [[mask], [mask, { objects: {} }], [{ blur: { sigma: 2, ...one } }]])
    return { steps: [...grid, ...steps] }
  },
  calculate({ random, grid, file: { color } }) {
    if (random() < 0.3) return undefined
    const smooth = { blur: { sigma: 1.5, ...(color ? {} : { component: 0 }) } }
    return { b: random() < 0.4 ? 'source' : { steps: [...grid, smooth] } }
  },
  mask({ random, grid, file: { color } }) {
    const side = random() < 0.5 ? 'above' : 'below'
    const threshold = { [side]: 'otsu', ...(color ? {} : { component: 0 }) }
    return { steps: [...grid, { threshold }] }
  },
}

/** A value inside the declared range. A window much larger than the working area shows nothing new. */
function ranged(
  random: Random,
  field: BlockParameter,
  largest: number,
): number | string | boolean | undefined {
  if (field.type === 'boolean') return random() < 0.5
  if (field.enum) return pick<string | number>(random, field.enum)
  if (field.type === 'string') return field.default
  const { minimum, exclusiveMinimum, maximum: declared } = field
  const low = minimum ?? exclusiveMinimum
  if (low === undefined || declared === undefined) return field.default
  const maximum = Math.min(declared, low + largest)
  // Errors like to hide at the ends of a range.
  const share = random()
  const value = share > 0.8 ? maximum : low + (maximum - low) * (share / 0.8) ** 3
  if (field.type === 'integer') return Math.max(Math.round(value), minimum ?? low + 1)
  return minimum === undefined
    ? Math.max(Number(value.toPrecision(3)), low + (maximum - low) / 100)
    : Number(value.toPrecision(3))
}

/** It needs one side, and the fits that cut or fill need both. */
function randomSize({ random, area }: Draft): Json {
  const width = whole(random, 1, area.width)
  if (random() < 0.5) return { resize: { width } }
  const height = whole(random, 1, area.height)
  return { resize: { width, height, fit: pick(random, ['inside', 'cover', 'contain', 'fill']) } }
}

function randomRegion({ random, area }: Draft): Json {
  const width = whole(random, Math.ceil(area.width / 2), area.width)
  const height = whole(random, Math.ceil(area.height / 2), area.height)
  const x = area.x + whole(random, 0, area.width - width)
  const y = area.y + whole(random, 0, area.height - height)
  return { region: { x, y, width, height } }
}

async function randomStep(
  { name, properties, choices, required, example }: TestBlock,
  draft: Draft,
): Promise<Json> {
  if (name === 'montage') {
    const previous = draft.names.at(-1) ?? 'source'
    return {
      montage: {
        images: [previous, previous],
        columns: whole(draft.random, 1, 2),
        gap: whole(draft.random, 0, 5),
      },
    }
  }
  if (name === 'region') return randomRegion(draft)
  if (name === 'resize') return randomSize(draft)
  const { random } = draft
  const shown = parametersOf(example.find((step) => blockName(step) === name) ?? {})
  const chosen = choices.length ? pick(random, choices) : []
  const others = choices.flat().filter((key) => !chosen.includes(key))
  const values: Record<string, Json[string]> = {}
  // Other values depend on these, so choose them first.
  const first = (key: string) => Number(key === 'component' || key === 'with')
  const fields = Object.entries(properties).sort(([a], [b]) => first(b) - first(a))
  for (const [key, field] of fields) {
    if (others.includes(key)) continue
    if (key === 'size' && (name === 'text' || name === 'scaleBar')) continue
    const needed = required.includes(key) || chosen.includes(key)
    const make = special[key]
    if (!make && !needed && random() < 0.4) continue
    const value = make
      ? await make(draft, values, name)
      : (ranged(random, field, draft.largest) ?? shown[key])
    if (value !== undefined) values[key] = value
    else if (needed)
      throw Error(
        `The random programs cannot choose "${key}" of ${name}. Give it a range, a list or a value in the example, or add it to "special" in tests/support/programs/random.ts.`,
      )
  }
  return { [name]: values }
}

export interface RandomOptions {
  readonly random: Random
  /** Longest side of the working area. */
  readonly side: number
  /** End with this block, to be sure that every block is tried. */
  readonly block?: string
}

/**
 * Build one program. Each block comes with the steps of its example, so `outline` always follows
 * `threshold` and `objects`. That is all a new block needs to take part.
 */
async function randomCase(
  engine: Engine,
  file: RandomFile,
  { random, side, block }: RandomOptions,
): Promise<{ test: Case; refused: readonly string[] }> {
  const length = (size: number) => {
    const largest = Math.min(size, side)
    const kind = random()
    if (kind < 0.5) return largest
    return whole(random, kind < 0.6 ? 1 : Math.ceil(largest / 3), largest)
  }
  const [width, height] = [length(file.width), length(file.height)]
  const x = whole(random, 0, file.width - width)
  const y = whole(random, 0, file.height - height)
  let area: CropOptions = { x, y, width, height }
  const complete = width === file.width && height === file.height
  let steps: readonly Json[] = complete && random() < 0.5 ? [] : [{ region: { ...area } }]
  let names: readonly string[] = []
  let latest: Pixels | undefined
  const run = async (steps: readonly Json[], want: 'pixels' | 'table') => {
    const { answers } = await engine.run(file.input, [{ open: file.open, steps, want }])
    return answers[0]?.result
  }
  const image = async (steps: readonly Json[]) => {
    const result = await run(steps, 'pixels')
    if (result?.kind !== 'pixels') throw Error('The engine gave no pixels')
    return result
  }

  /** Add one block with the steps before it in its example. */
  async function add(chosen: TestBlock) {
    const next = [...steps]
    const known = [...names]
    // Gray preserves object numbers. Merge needs a mask or intensities for each color.
    if (
      chosen.name === 'merge' &&
      ['objects', 'keep', 'split'].includes(blockName(next.at(-1) ?? {}))
    )
      next.push({ threshold: { above: 0 } })
    if (chosen.name === 'montage' && next.length) {
      const name = `step ${next.length}`
      next[next.length - 1] = { ...next.at(-1), name }
      known.push(name)
    }
    let left = area
    for (const example of chosen.example) {
      const description = descriptionOf(engine, example)
      if (!description) throw Error(`The example of ${chosen.name} has an unknown block`)
      const before = [...next]
      const samples = async () => {
        if (before.length > steps.length) return image(before)
        latest ??= await image(before)
        return latest
      }
      const step = await randomStep(description, {
        random,
        file,
        // A blur reaches four times this far, which leaves room for tiles without an image edge.
        largest: Math.ceil(side / 24),
        area: left,
        names: known,
        grid: gridOf(before),
        samples,
      })
      if (blockName(step) === 'region') left = rectangle(parametersOf(step))
      const { degrees } = parametersOf(step)
      if (typeof degrees === 'number' && degrees % 90) {
        const { width, height } = rotationDimensions(left.width, left.height, degrees)
        // A smaller level rounds its sizes.
        left = { x: 0, y: 0, width: Math.max(1, width - 8), height: Math.max(1, height - 8) }
      }
      const name = `step ${next.length + 1}`
      const named = description.gives === 'image' && ('name' in example || random() < 0.3)
      if (named) known.push(name)
      next.push(named ? { ...step, name } : step)
      engine.check(next)
    }
    const result = await run(next, wanted(engine, next))
    ;[steps, names, area] = [next, known, left]
    latest = result?.kind === 'pixels' ? result : undefined
  }

  const refused: string[] = []
  // A montage starts its own grid, so use it as the final step.
  const images = engine.blocks.filter(({ gives, name }) => gives === 'image' && name !== 'montage')
  const final = block ? engine.blocks.filter(({ name }) => name === block) : engine.blocks
  if (!final.length) throw Error(`There is no block "${block}"`)
  const attempt = async (chosen: TestBlock) => {
    // Small fixtures can have just one row. Only ask for labels where a line will fit.
    if (chosen.name === 'text' || chosen.name === 'scaleBar') {
      const { width, height } = latest ?? (await image(steps))
      if (chosen.name === 'text' ? width < 24 || height < 28 : width < 96 || height < 32) return
    }
    // Several measured values without colors have no gray.
    if (chosen.name === 'gray' && !file.color && (latest ?? (await image(steps))).components > 1)
      return
    try {
      await add(chosen)
    } catch (error) {
      if (!(error instanceof ImageError)) throw error
      // The description does not say which kinds a block takes. This one is right to refuse.
      if (/the step before it gives|Use gray or component on one of them/u.test(error.message))
        return
      // A second image that starts from the file is turned with the first, but only by right angles.
      // A page is found again in it, and other steps before can move its edges.
      const turned = steps.some(
        (step) =>
          Number(parametersOf(step).degrees ?? 0) % 90 || pageGrid.includes(blockName(step)),
      )
      if (
        turned &&
        /different (?:sizes|places|coordinate)|has a position|covers? every/u.test(error.message)
      )
        return
      // The program sets one end of a range, and the measured other end lies before it.
      if (/goes from .* Set "min" to less than "max"/u.test(error.message)) return
      // Page steps take scans, and automatic alignment needs details that a random region may not have.
      if (/Cannot align these images/u.test(error.message)) return
      if (/Use a full range 8 or 16 bit/u.test(error.message)) {
        const { data } = latest ?? (await image(steps))
        if (!file.color || !(data instanceof Uint8Array)) return
      }
      // The description allows what the engine refuses. The caller counts these.
      refused.push(`${chosen.name}: ${error.message}`)
    }
  }
  for (let count = whole(random, 0, 2); count > 0; count--) await attempt(pick(random, images))
  await attempt(pick(random, final))
  const test: Case = {
    file: file.id,
    open: file.open,
    steps,
    tiles: tileSizes(random, area),
    part: [share(random), share(random), share(random), share(random)],
    memory: whole(random, 6, 40) * mib,
  }
  return { test, refused }
}

/**
 * The small size puts tile edges inside the image, where a window needs its neighbours. Half of the
 * time the other one leaves a single row or column for the last tile.
 */
function tileSizes(random: Random, { width, height }: CropOptions) {
  const narrow = Array.from({ length: 170 }, (_, i) => i + 31).filter(
    (size) => (width - 1) % size === 0 || (height - 1) % size === 0,
  )
  return [
    whole(random, 13, 41),
    narrow.length && random() < 0.5 ? pick(random, narrow) : whole(random, 60, 200),
  ]
}

// ------------------------------------------------------------------------------ short failures

const removed = <T>(list: readonly T[], index: number) => list.filter((_, i) => i !== index)
const replaced = <T>(list: readonly T[], index: number, item: T) =>
  list.map((old, i) => (i === index ? item : old))

/** Smaller cases, the largest changes first. Some are not valid programs. */
function* smaller(engine: Engine, { width, height }: RandomFile, test: Case): Generator<Case> {
  const { steps } = test
  // Start with the whole image as a region, because a region can shrink.
  const regions = steps.filter((step) => blockName(step) === 'region').length
  if (!regions && !('region' in test.open))
    yield { ...test, steps: [{ region: { x: 0, y: 0, width, height } }, ...steps] }
  for (const [index, step] of steps.entries())
    if (blockName(step) !== 'region' || regions > 1) yield { ...test, steps: removed(steps, index) }
  for (const [index, step] of steps.entries()) {
    const block = blockName(step)
    const values = parametersOf(step)
    const change = (changed: Json): Case => ({
      ...test,
      steps: replaced(steps, index, { ...step, [block]: { ...values, ...changed } }),
    })
    if (block === 'region') {
      const { x, y, width, height } = rectangle(values)
      if (width > 1) yield change({ width: width >> 1 })
      if (height > 1) yield change({ height: height >> 1 })
      if (width > 1) yield change({ x: x + (width >> 1), width: width - (width >> 1) })
      if (height > 1) yield change({ y: y + (height >> 1), height: height - (height >> 1) })
      continue
    }
    const { name, ...plain } = step
    if (name !== undefined) yield { ...test, steps: replaced(steps, index, plain) }
    const fields = descriptionOf(engine, step)?.properties
    for (const [key, value] of Object.entries(values)) {
      const { [key]: _, ...others } = values
      yield { ...test, steps: replaced(steps, index, { ...step, [block]: others }) }
      const field = fields?.[key]
      if (typeof value !== 'number' || (field?.type !== 'integer' && field?.type !== 'number'))
        continue
      const low = field.minimum ?? field.exclusiveMinimum ?? 0
      const half = low + (value - low) / 2
      const next = field.type === 'integer' ? Math.floor(half) : Number(half.toPrecision(2))
      if (next < value) yield change({ [key]: next })
    }
  }
  for (const index of test.tiles.keys())
    if (test.tiles.length > 1) yield { ...test, tiles: removed(test.tiles, index) }
}

/** Shorten a failing case for as long as the same rule fails. */
async function shrink(engine: Engine, file: RandomFile, failure: Failure, milliseconds = 5000) {
  const end = performance.now() + milliseconds
  let shortest = failure
  for (let found = true; found && performance.now() < end; ) {
    found = false
    const { rule, detail: _, ...test } = shortest
    for (const candidate of smaller(engine, file, test)) {
      if (performance.now() >= end) break
      try {
        engine.check(candidate.steps)
      } catch {
        continue
      }
      const [failed] = await judge(engine, file, candidate, [rule])
      // A program that does not run at all is another problem.
      if (!failed || failed.detail.startsWith('It does not run')) continue
      shortest = failed
      found = true
      break
    }
  }
  return shortest
}

export interface RandomResult {
  readonly test: Case
  readonly failures: readonly Failure[]
  /** Blocks that the descriptions allow and the engine refused, with its reason. */
  readonly refused: readonly string[]
}

/** Build one random program for a file and check every rule. Failures come back shortened. */
export async function tryRandomProgram(
  engine: Engine,
  file: RandomFile,
  options: RandomOptions,
): Promise<RandomResult> {
  const { test, refused } = await randomCase(engine, file, options)
  const failures: Failure[] = []
  for (const failure of await judge(engine, file, test, ruleNames))
    failures.push(await shrink(engine, file, failure))
  return { test, failures, refused }
}

/** Run a printed failure again. */
export const repeat = (engine: Engine, file: RandomFile, { rule, detail: _, ...test }: Failure) =>
  judge(engine, file, test, [rule])
