// The playground and the picture tools run in the same kind of worker.
import {
  type Chain,
  describeBlocks,
  type ImageView,
  type Opening,
  type Program,
  run,
  StepError,
  type StepReport,
} from 'purejsimage/blocks'
import { ChoiceError, type ConvertRecipe, convert, explainConvert } from 'purejsimage/convert'
import {
  type Inventory,
  inspect,
  preview,
  readPoint,
  scan,
  selectInput,
  thumbnailSelection,
} from 'purejsimage/inspect'
import { scientificPaletteTable } from '../../../../src/scientific/palettes.ts'
import { citeAnswers } from '../cite/work.ts'
import { paperAnswers } from '../pdf/paper.ts'
import { pictureAnswers } from '../pictures/work.ts'
import { endingOf, fromJson, isValues, toJson, type Values } from './program.ts'
import type {
  Calls,
  Name,
  Opened,
  Picture,
  Place,
  Placed,
  Saved,
  Sent,
  Show,
  StepResult,
} from './protocol.ts'

type Answers = {
  readonly [K in Name]: (
    ask: Calls[K]['ask'],
    signal: AbortSignal,
    part: (part: Sent<Calls[K]['part']>) => void,
  ) => Promise<Sent<Calls[K]['give']>>
}

/** Finished work that stays, so that a new last step runs alone. */
const cacheBytes = 256 * 1024 * 1024
/** Longest side of the exact picture. Tiles are sharper. */
const pictureSide = 1600

let place: Place | undefined
let inventory: Inventory | undefined
let opened: { readonly key: string; readonly image: Opening } | undefined
let view: { readonly key: string; readonly tiles: ImageView; readonly show: Show } | undefined

function sourceOf({ files, primary, address }: Place) {
  if (address) return { input: new URL(address), options: {} }
  const { input, ...options } = selectInput([...files], primary)
  return { input, options }
}

const current = () => {
  if (!place) throw new Error('Open a file first.')
  return place
}

async function closeAll() {
  const [image, tiles] = [opened?.image, view?.tiles]
  opened = undefined
  view = undefined
  // A failed opening has nothing left to close.
  await Promise.allSettled([tiles?.close(), image?.close()])
}

const isChain = (value: unknown): value is Chain =>
  typeof value === 'object' && value !== null && 'trace' in value && 'toJSON' in value

/** Add the steps one by one, so that programs with the same start share finished work. */
function continued(chain: Chain, steps: Program['steps']): Chain {
  for (const { name, ...step } of steps) {
    const [entry] = Object.entries(step)
    const method: unknown = entry && Reflect.get(chain, entry[0])
    if (!entry || typeof method !== 'function')
      throw new Error(`There is no block "${entry?.[0] ?? ''}".`)
    const next: unknown = Reflect.apply(method, chain, [entry[1]])
    if (!isChain(next)) throw new Error(`"${entry[0]}" is not a block.`)
    chain = typeof name === 'string' ? next.as(name) : next
  }
  return chain
}

/** Enough for the types. `run` checks every field, block and value. */
const isProgram = (value: Saved | Program): value is Program => value.version === 1

function chainOf({ outputs: _outputs, ...program }: Saved): Chain {
  if (!isProgram(program)) throw new Error('This is not a program.')
  const now = current()
  const { input, options } = sourceOf(now)
  const inputs = Object.fromEntries(now.inputs.map(({ name, input }) => [name, input]))
  // A wrong block or value throws here, with the number of the step.
  run(input, program, { ...options, inputs })
  const { steps, ...start } = program
  const key = JSON.stringify(start.open ?? {})
  if (opened?.key !== key) {
    void closeAll()
    opened = { key, image: run(input, { ...start, steps: [] }, { ...options, inputs, cacheBytes }) }
  }
  return continued(opened.image, steps)
}

const upTo = (program: Saved, step: number): Saved => ({
  ...program,
  steps: program.steps.slice(0, step),
})

/** The steps that can run, and why the next one cannot. */
function startOf(program: Saved): { chain: Chain; refused?: Sent<StepResult> } {
  try {
    return { chain: chainOf(program) }
  } catch (error) {
    if (!(error instanceof StepError) || !error.step) throw error
    const { step, block, message } = error
    // The page says itself which step failed.
    const reason = message.replace(`Step ${step} (${block}) failed. `, '')
    const refused = { step, block, used: {}, found: [], notes: [], error: reason }
    return { chain: startOf(upTo(program, step - 1)).chain, refused }
  }
}

/** Values as colors. The picture has 256 grays from `black` to `white`. */
function paint(
  rgba: Uint8ClampedArray<ArrayBuffer>,
  { palette = 'grayscale', range }: Show,
  [black, white]: readonly [number, number],
) {
  if (palette === 'grayscale' && !range) return
  const colors = scientificPaletteTable(palette)
  const [low, high] = range ?? [black, white]
  const place = Uint8Array.from({ length: 256 }, (_, gray) => {
    const value = black + (gray / 255) * (white - black)
    return Math.max(0, Math.min(255, Math.round((255 * (value - low)) / (high - low))))
  })
  for (let i = 0; i < rgba.length; i += 4) {
    const at = 3 * (place[rgba[i] ?? 0] ?? 0)
    rgba[i] = colors[at] ?? 0
    rgba[i + 1] = colors[at + 1] ?? 0
    rgba[i + 2] = colors[at + 2] ?? 0
  }
}

type Made = Pick<NonNullable<StepReport['result']>, 'rgba' | 'width' | 'height' | 'range'>
function pixelsOf({ rgba, width, height, range }: Made, show: Show) {
  if (range) paint(rgba, show, range)
  return new ImageData(rgba, width, height)
}
async function smallOf(made: Made, show: Show) {
  const scale = Math.min(1, 104 / made.width, 78 / made.height)
  const width = Math.max(1, Math.round(made.width * scale))
  const height = Math.max(1, Math.round(made.height * scale))
  const pixels = pixelsOf({ ...made, rgba: made.rgba.slice() }, show)
  const bitmap = await createImageBitmap(pixels, { resizeWidth: width, resizeHeight: height })
  const context = new OffscreenCanvas(width, height).getContext('2d')
  if (!context) throw new Error('This browser has no 2D canvas in a worker.')
  context.drawImage(bitmap, 0, 0)
  bitmap.close()
  return context.getImageData(0, 0, width, height)
}

async function resultOf(
  { step, block, used, found, notes, histogram, result, error }: StepReport,
  { shown, small, show }: Pick<Calls['trace']['ask'], 'shown' | 'small' | 'show'>,
): Promise<Sent<StepResult>> {
  const facts = { step, block, found, notes, ...(isValues(used) ? { used } : { used: {} }) }
  // Only values have a palette. A mask stays black and white.
  const own = result?.kind === 'values' ? show : {}
  const { range: _range, ...palette } = own
  const little = result && small ? await smallOf(result, step === shown ? own : palette) : undefined
  let picture: Sent<Picture> | undefined
  if (result && step === shown) {
    const { scale, exact, kind, range } = result
    const bitmap = pixelsOf(result, own)
    picture = { bitmap, ...placedIn(result), scale, exact, kind, ...(range ? { range } : {}) }
  }
  return {
    ...facts,
    ...(result ? { kind: result.kind, exact: result.exact } : {}),
    ...(picture ? { picture } : {}),
    ...(little ? { small: little } : {}),
    ...(histogram ? { histogram } : {}),
    ...(error === undefined ? {} : { error }),
  }
}

const placedIn = ({ area, flipX, flipY, swapped }: Placed): Placed => ({
  area,
  ...(flipX ? { flipX } : {}),
  ...(flipY ? { flipY } : {}),
  ...(swapped ? { swapped } : {}),
})

const blobOf = ({ bytes, mimeType }: { bytes: Uint8Array; mimeType: string }) =>
  new Blob([new Uint8Array(bytes)], { type: mimeType })

/** Enough for the types. `convert` checks every field. */
const checkedRecipe = (recipe: Values): ConvertRecipe => recipe

/** What `convert` reads by itself. The other selections need a chain. */
const plain = ['dataset', 'axes', 'at', 'channel', 'frame', 'stored']

export const answers: Answers = {
  ...pictureAnswers,
  ...paperAnswers,
  ...citeAnswers,
  async describe() {
    return { blocks: describeBlocks() }
  },

  async scan(ask, signal) {
    inventory = await scan([...ask.files], { signal })
    return inventory
  },

  async thumbnail(ask, signal) {
    const entry = inventory?.entries.find(({ primary }) => primary === ask.primary)
    const selection = entry && thumbnailSelection(entry, 232)
    if (!selection) return { text: '' }
    const { input, options } = sourceOf(ask)
    const {
      bytes,
      mimeType,
      selection: made,
    } = await preview(input, { ...options, ...selection, signal })
    const text = made?.fixed.map(({ axis, index }) => `${axis} ${index}`).join(', ') ?? ''
    return { bitmap: blobOf({ bytes, mimeType }), text }
  },

  async open(ask, signal) {
    place = ask
    if (ask.files.length < 2) inventory = undefined
    const { dataset: wanted } = ask
    const { input, options } = sourceOf(ask)
    // Inspection starts a page at the requested index. Keep the first page of names
    // when the choice is already there.
    let inspection = await inspect(input, { ...options, signal })
    if (wanted !== undefined && !inspection.datasets.some(({ index }) => index === wanted))
      inspection = await inspect(input, { ...options, dataset: wanted, signal })
    const { datasets, datasetCount } = inspection
    let choices: Opened['choices']
    let suggested: ConvertRecipe | undefined
    // Only the converter lists the names and distinguishes images from coordinate arrays.
    if (datasetCount > 1 && inspection.status === 'open' && !datasets.every((item) => item.id)) {
      try {
        await explainConvert(input, { format: 'npy' }, { ...options, signal })
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof ChoiceError && error.code === 'CHOOSE_DATASET') {
          choices = error.choices.filter((choice) => 'dataset' in choice)
          suggested = error.suggested
        }
      }
    }
    const index = wanted ?? suggested?.dataset
    const dataset =
      index === undefined
        ? (datasets.find(({ role }) => role === 'main') ??
          datasets.find(({ operations }) => operations.includes('preview')) ??
          datasets[0])
        : datasets.find((item) => item.index === index)
    let open: Values = datasetCount > 1 && dataset ? { dataset: dataset.index } : {}
    if (dataset && inspection.status === 'open') {
      // Sizes of a smaller level do not count here. Programs work on the full image.
      const { levels: _levels, ...whole } = dataset
      const { at, frame } = {
        at: undefined,
        frame: undefined,
        ...thumbnailSelection({ ...inspection, datasets: [whole], datasetCount: 1 }, pictureSide),
      }
      open = { ...open, ...(at ? { at } : {}), ...(frame === undefined ? {} : { frame }) }
    }
    if (
      dataset &&
      !dataset.width &&
      choices?.some((choice) => choice.dataset === dataset.index && choice.size)
    ) {
      const selection =
        suggested?.dataset === dataset.index
          ? suggested
          : (
              await explainConvert(
                input,
                { format: 'npy', dataset: dataset.index, choose: 'suggested' },
                { ...options, signal },
              )
            ).recipe
      const { axes, at } = selection
      open = { ...open, ...(axes ? { axes } : {}), ...(at ? { at } : {}) }
    }
    return { ...openedOf(ask, inspection, open, dataset?.index), ...(choices ? { choices } : {}) }
  },

  async inputs({ inputs }) {
    place = { ...current(), inputs }
    await closeAll()
    return {}
  },

  async trace({ program, size, shown, small, show }, signal, part) {
    const start = performance.now()
    let before: StepReport | undefined
    /** A failed step shows the picture before it. */
    const pictureBefore = async (step: number) => {
      if (!before || step > shown) return {}
      const { picture } = await resultOf(before, { shown: before.step, small: false, show })
      return picture ? { picture } : {}
    }
    const { chain, refused } = startOf(program)
    for await (const report of chain.trace({ size, signal })) {
      const result = await resultOf(report, { shown, small, show })
      const failed = report.error !== undefined
      part({ ...result, ...(failed ? await pictureBefore(report.step) : {}) })
      if (failed) return { milliseconds: performance.now() - start }
      before = report
    }
    if (refused) part({ ...refused, ...(await pictureBefore(refused.step)) })
    return { milliseconds: performance.now() - start }
  },

  async exact({ program, shown, placed, table, show }, signal) {
    const chain = chainOf(upTo(program, shown))
    const { width = pictureSide, height = pictureSide } = placed?.area ?? {}
    const small = Math.max(width, height) > pictureSide
    const picture = small ? chain.resize({ width: pictureSide, height: pictureSide }) : chain
    // Both are asked for in one turn, so they share their reads.
    const [measured, made] = await Promise.all([
      table ? chainOf(program).table({ signal }) : undefined,
      picture.file({ format: 'png', ...show, signal }),
    ])
    const whole: Placed = { area: { x: 0, y: 0, width: made.width, height: made.height } }
    const { area, swapped } = placed ?? whole
    const facts = measured ?? made
    const [output] = Object.values(made.program.outputs ?? {})
    const range = output && 'range' in output ? output.range : undefined
    // The picture on the screen is not what the person asked for, so its own lines go.
    const drawn = new Set(made.changes.map(({ message }) => message))
    const extra = small && !measured ? `${shown + 1} ` : 'Wrote '
    const lines = facts.report
      .split('\n')
      .filter((line) => !drawn.has(line) && !line.startsWith('Wrote ') && !line.startsWith(extra))
    const { open, steps } = fromJson(facts.program)
    const { outputs } = fromJson(program)
    const own = {
      open,
      steps: steps.slice(0, program.steps.length),
      ...(outputs ? { outputs } : {}),
    }
    return {
      program: toJson(own, facts.program.library),
      exact: measured?.exact ?? true,
      report: lines.join('\n'),
      changes: (measured?.changes ?? []).map(({ code, message }) => ({ code, message })),
      picture: {
        bitmap: blobOf(made),
        kind: 'color',
        ...(placed ?? whole),
        scale: (swapped ? area.height : area.width) / made.width,
        exact: true,
        ...(Array.isArray(range) ? { range: [range[0], range[1]] as const } : {}),
      },
      ...(measured
        ? {
            table: {
              rowCount: measured.rowCount,
              columns: measured.columns.map(({ name, unit, values }) => ({
                name,
                values,
                ...(unit ? { unit } : {}),
              })),
            },
          }
        : {}),
    }
  },

  async tiles({ program, show }, signal) {
    const key = JSON.stringify(program)
    if (view?.key !== key) {
      const old = view
      const tiles = await chainOf(program).view({ store: 'disk' })
      view = { key, tiles, show }
      void old?.tiles.close()
      signal.throwIfAborted()
    }
    view = { ...view, show }
    const { tileSize, levels } = view.tiles
    return {
      tileSize,
      levels: levels.map(({ width, height, columns, rows, scale, exact }) => ({
        width,
        height,
        columns,
        rows,
        scale,
        exact,
      })),
    }
  },

  async tile({ level, x, y }, signal) {
    if (!view) throw new Error('This picture has no tiles.')
    const { tiles, show } = view
    const tile = await tiles.tile({ level, x, y, signal })
    return { bitmap: pixelsOf(tile, tiles.kind === 'values' ? show : {}) }
  },

  async value({ x, y }, signal) {
    if (!view) return { values: [] }
    const { tiles } = view
    const { tileSize, levels } = tiles
    const [first] = levels
    if (!first?.exact) return { values: [] }
    // `x` and `y` are shares of the picture, so that a turned picture needs nothing special.
    const across = Math.min(first.width - 1, Math.floor(x * first.width))
    const down = Math.min(first.height - 1, Math.floor(y * first.height))
    const [column, row] = [Math.floor(across / tileSize), Math.floor(down / tileSize)]
    const tile = await tiles.tile({ level: 0, x: column, y: row, signal })
    const { data, width, components } = tile.pixels()
    const at = ((down - row * tileSize) * width + across - column * tileSize) * components.length
    const unit = components[0]?.unit
    return {
      values: Array.from(components, (_, i) => Number(data[at + i])),
      ...(unit ? { unit } : {}),
    }
  },

  async points({ open: { stored, ...open }, points }, signal) {
    const { input, options } = sourceOf(current())
    return {
      points: await Promise.all(
        points.map(async ({ x, y }) => {
          const point = await readPoint(input, { ...options, ...open, x, y, signal })
          if (stored || point.described === undefined) return point
          const unit = point.conversion?.unit
          return { ...point, value: point.described, ...(unit ? { unit } : {}) }
        }),
      ),
    }
  },

  async convert({ program, recipe }, signal) {
    const { open = {}, steps } = program
    const { input, options } = sourceOf(current())
    // A photo without steps goes the short way, which reads less and keeps files that already fit.
    const direct = !steps.length && Object.keys(open).every((key) => plain.includes(key))
    try {
      const made = direct
        ? await convert(input, checkedRecipe({ ...open, ...recipe }), { ...options, signal })
        : await convert(chainOf(program), checkedRecipe(recipe), { signal })
      const { width, height, unchanged, report, changes } = made
      return {
        blob: blobOf(made),
        width,
        height,
        unchanged,
        report,
        recipe: isValues(made.recipe) ? made.recipe : {},
        changes: changes.map(({ code, message }) => ({ code, message })),
      }
    } catch (error) {
      if (!(error instanceof ChoiceError)) throw error
      const { message, suggested } = error
      return { choice: message, ...(isValues(suggested) ? { suggested } : {}) }
    }
  },

  async results({ program }, signal) {
    const { outputs } = isProgram(program) ? program : {}
    const made = await chainOf(program).results(outputs, { signal })
    return {
      files: Object.entries(made).map(([name, file]) => ({
        name: `${name}.${endingOf(outputs?.[name]?.format ?? file.mimeType.replace(/^(?:image|text|application)\/(?:x-)?/u, ''))}`,
        blob: blobOf(file),
      })),
    }
  },

  async look({ program }, signal) {
    return { blob: blobOf(await chainOf(program).look({ signal })) }
  },
}

function openedOf(
  { primary, address }: Place,
  inspection: Opened['inspection'],
  open: Values,
  dataset: number | undefined,
): Opened {
  const entry = inventory?.entries.find((item) => item.primary === primary)
  const folder = primary.slice(0, primary.lastIndexOf('/') + 1)
  const others = entry?.members.filter(({ path }) => path !== primary) ?? []
  return {
    name: address ? (new URL(address).pathname.split('/').pop() ?? address) : primary,
    inspection,
    open,
    size: others.reduce((sum, { byteLength }) => sum + byteLength, inspection.byteLength),
    companions: others.map(({ path }) => path.slice(folder.length)),
    ...(dataset === undefined ? {} : { dataset }),
  }
}

/** Close the file before another one opens. */
export const stopAll = closeAll
