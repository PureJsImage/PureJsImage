import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import { connector, savedProgram } from '../blocks/connect.ts'
import { isObject } from '../blocks/other.ts'
import { Histogram, histogramOf, rangeOf } from '../blocks/shared/histogram.ts'
import { measured } from '../blocks/shared/measured.ts'
import { onlyDown } from '../blocks/shared/north-up.ts'
import { blackAndWhite, isGray, painter, shownChannels } from '../blocks/shared/paint.ts'
import { northFirst } from '../blocks/shared/turn.ts'
import { absolute } from '../blocks/shared/window.ts'
import { firstOf, type Request } from '../blocks/sources.ts'
import {
  type Context,
  foundOnceRead,
  given,
  imageBytes,
  notesOf,
  ownValue,
  type Step,
  Unmet,
  wholeArea,
} from '../blocks/step.ts'
import { Table } from '../blocks/table.ts'
import { blankTile, copyTile } from '../engine/tile.ts'
import type { EngineValue, ImageKind } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import type { OperationJsonObject } from '../operations/descriptor.ts'
import { kept } from './answers.ts'
import type { OpenFile } from './open-file.ts'
import { type PicturePlace, placeOf } from './place.ts'
import { levelsOf, marked, startOf } from './program.ts'
import { toRgba } from './rgba.ts'
import { levelCount } from './view.ts'

export interface TraceOptions {
  /**
   * Longest side of the pictures in pixels, from 64 to 2048. Defaults to 512. The steps run on a
   * copy of the image that is at most this large.
   */
  readonly size?: number
  readonly signal?: AbortSignal
}

/** How often each value occurs, in bars of equal width. */
export interface ValueHistogram {
  readonly component: string
  /** Lower end of the first bar. A bar holds the values above its lower end, up to its upper end. */
  readonly low: number
  readonly step: number
  readonly counts: readonly number[]
}

/** What one step made of a small copy of the image. */
export interface StepReport {
  /** 0 is the opened image. Steps count from 1. */
  readonly step: number
  readonly block: string
  readonly name?: string
  /** The parameters that were used, with the numbers that were found. */
  readonly used: OperationJsonObject
  /** Names of the parameters whose number was found in the image, such as `ranges.red.min`. */
  readonly found: readonly string[]
  /** What the step gives. Omitted when it failed. */
  readonly result?: PicturePlace & {
    readonly kind: ImageKind
    readonly width: number
    readonly height: number
    readonly rgba: Uint8ClampedArray<ArrayBuffer>
    /** The values that became black and white. Omitted for colors and numbered objects. */
    readonly range?: readonly [black: number, white: number]
    /** Full-resolution pixels under one pixel of the picture. */
    readonly scale: number
    /** False when the step ran on a smaller copy. Counts and measures are estimates then. */
    readonly exact: boolean
    /** Only when `exact`. */
    readonly table?: Table
  }
  /** What the step read, for blocks that work on one value per pixel. */
  readonly histogram?: ValueHistogram
  readonly notes: readonly string[]
  readonly milliseconds: number
  /** Why the step failed. It is the last report then. */
  readonly error?: string
}

const bars = 256

function barsOf({ origin, counts, first, width }: Histogram, component: string): ValueHistogram {
  let low = counts.findIndex((count) => count > 0)
  if (low < 0) low = 0
  const high = Math.max(
    low,
    counts.findLastIndex((count) => count > 0),
  )
  const each = Math.ceil((high - low + 1) / bars)
  const grouped = new Array<number>(Math.ceil((high - low + 1) / each)).fill(0)
  for (let i = low; i <= high; i++) {
    const at = Math.floor((i - low) / each)
    grouped[at] = (grouped[at] ?? 0) + (counts[i] ?? 0)
  }
  const start = absolute(origin, (first + low) * width)
  return { component, low: start, step: each * width, counts: grouped }
}

/** The picture of a step, in one array. */
function pictureOf(context: Context, step: Step, range: EngineValue<Float64Array>) {
  const { image } = step
  const { width, height } = image
  const channels = shownChannels(step)
  return ownValue(context, {
    key: `${image.key}:picture`,
    name: 'trace',
    needs: [range],
    image,
    block: 256,
    bytes: width * height * channels + imageBytes(image) / 4,
    begin([found]) {
      const paint = painter(step)
      const used = given(found, Float64Array)
      const shape = { type: 'uint8', channels } as const
      const picture = blankTile(shape, wholeArea(image))
      const data = new Uint8Array(picture.data.buffer)
      return {
        add(tile) {
          const { x, y, width } = tile
          const painted = { data: paint(tile, used), stride: width * channels, channels }
          copyTile({ x, y, width, height: tile.height, ...painted }, picture)
        },
        finish: () => ({ rgba: toRgba(data, channels), used }),
      }
    },
  })
}

const isPicture = (
  value: unknown,
): value is { rgba: Uint8ClampedArray<ArrayBuffer>; used: Float64Array } =>
  typeof value === 'object' && value !== null && 'rgba' in value

/** What each step makes, one report after the other, as soon as it is finished. */
export async function* traceOf(
  file: OpenFile,
  program: Request,
  { size = 512, signal: own }: TraceOptions = {},
): AsyncGenerator<StepReport, void, undefined> {
  const { engine } = file
  const main = firstOf(file.main, program)
  const { steps } = program
  const signal = combineAbortSignals(file.signal, own)
  const open = main.select.region
  await file.open([program])
  const start = file.sources.start(main, 1)
  const held: (() => Promise<void>)[] = []

  /** The largest level that is at most as large as the pictures. */
  const levelFor = async (request: Request, shown: Step, region: typeof open) => {
    const count = levelCount(shown.image, size)
    const levels = await levelsOf(file, request, { count, largest: count - 1, region })
    held.push(levels.release)
    return levels.at(count - 1, (step) => kept(marked(step)))
  }

  async function report(step: number, made: Step, before: Step, begun: number) {
    const { block = 'open', definition, values = {}, name } = steps[step - 1] ?? {}
    const context: Context = { step, block, images: new Map() }
    // A map has its northern row first.
    const drawn = onlyDown(made.image) ? made : northFirst(context, made)
    const picture = pictureOf(context, drawn, rangeOf(context, made))
    const { automatic } = made
    const chosen = automatic.filter((item) => !item.within && item.step === step)
    const { factorX: scale } = made.layout
    const exact = scale === start.layout.factorX
    // The bars show what a step read, so that a level can be chosen by eye.
    const read = definition?.parameters.component ? measured(before, values, context) : undefined
    // A condition is about the full size.
    const conditions = (made.checks ?? []).slice(before.checks?.length ?? 0)
    const wanted: EngineValue[] = [
      ...automatic.map(({ value }) => value),
      picture,
      ...(read ? [histogramOf(context, read.image, [read])] : []),
      ...(made.table && exact ? [made.table] : []),
      ...(exact ? conditions : []),
    ]
    file.remember(wanted)
    file.beginRead()
    const [answer] = engine.run([{ values: wanted, signal }])
    const numbers = (await answer) ?? []
    const [painted, ...rest] = numbers.slice(automatic.length)
    if (!isPicture(painted)) throw invalidInput('The step gave no picture')
    const histogram = rest.find((value) => value instanceof Histogram)
    const table = rest.find((value) => value instanceof Table)
    const unmet = rest.find((value) => value instanceof Unmet)
    if (unmet) throw unmet.failure()
    const bars = histogram && read ? barsOf(histogram, read.component.id) : undefined
    const roundedRange =
      bars &&
      typeof histogram?.origin === 'bigint' &&
      (Math.abs(bars.low) > Number.MAX_SAFE_INTEGER ||
        Math.abs(bars.low + bars.step * bars.counts.length) > Number.MAX_SAFE_INTEGER)
    const warnings = table?.precisionNotes() ?? []
    if (roundedRange)
      warnings.push(
        'The histogram uses float64. Its bin edges can lose digits. Use statistics for the exact limits.',
      )
    const saved = savedProgram(steps.slice(0, step), made, numbers)[step - 1]
    const [used] = Object.values(saved ?? {})
    const { width, height, kind } = made.image
    const [low = 0, high = 1] = painted.used
    return {
      step,
      block,
      ...(name ? { name } : {}),
      used: isObject(used) ? used : values,
      found: chosen.map(({ parameter }) => [parameter].flat().join('.')),
      result: {
        kind,
        width,
        height,
        ...placeOf(drawn),
        rgba: painted.rgba,
        ...(isGray(made) ? { range: blackAndWhite(made, low, high) } : {}),
        scale,
        exact:
          exact &&
          !warnings.length &&
          !made.notes.some((note) => typeof note === 'function' && note() !== undefined),
        ...(table ? { table } : {}),
      },
      ...(bars ? { histogram: bars } : {}),
      notes: [
        ...warnings,
        ...notesOf(made.notes.filter((note) => !before.notes.includes(note))),
        ...foundOnceRead(made).filter((note) => !foundOnceRead(before).includes(note)),
        ...(made.planes && !step
          ? [
              `This is position 0 of ${made.planes.steps.length} along ${made.planes.axes.map((axis) => `"${axis}"`).join(' and ')}.`,
            ]
          : []),
        ...(conditions.length && !exact
          ? [`Step ${step} (${block}) was not checked, because it needs the image at full size.`]
          : []),
      ],
      milliseconds: performance.now() - begun,
    }
  }

  let step = 0
  let begun = performance.now()
  try {
    const { open: chosen } = program
    const opened = { steps: [], ...(chosen ? { open: chosen } : {}) }
    const whole = await levelFor(opened, start, open)
    const source = whole.start(main, 1)
    yield await report(0, source, { ...source, notes: [], onceRead: [] }, begun)
    if (!steps.length) return
    step = 1
    begun = performance.now()
    // A region is read at a larger level, so that its picture is as sharp as the others.
    const { region, skip } = startOf(open, steps)
    const shown = skip
      ? await connector(file.sources, file.main)({ ...opened, steps: steps.slice(0, 1) })
      : start
    const from = await levelFor(program, shown, region)
    const trail: Step[] = []
    // Every step before the one that fails still has a picture.
    const viewScale = 2 ** (levelCount(shown.image, size) - 1)
    const failed = await connector(from, file.main, { skip, adapt: kept, viewScale })(
      program,
      (made) => trail.push(made),
    ).then(
      () => undefined,
      (error: unknown) => ({ error }),
    )
    for (; step < trail.length; step++) {
      const [before, made] = [trail[step - 1], trail[step]]
      if (!before || !made) break
      yield await report(step, made, before, begun)
      begun = performance.now()
    }
    if (failed) throw failed.error
  } catch (error) {
    throwIfAborted(signal)
    if (!step) throw error
    const { block = 'open', values = {}, name } = steps[step - 1] ?? {}
    yield {
      step,
      block,
      ...(name ? { name } : {}),
      used: values,
      found: [],
      notes: [],
      milliseconds: performance.now() - begun,
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    for (const release of held) await release()
    await file.settle()
  }
}

export function checkTrace({ size = 512 }: TraceOptions) {
  if (!Number.isInteger(size) || size < 64 || size > 2048)
    throw invalidInput('Set "size" to a whole number from 64 to 2048.')
}
