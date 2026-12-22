import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import type { ProgramStep } from '../blocks/check.ts'
import { Histogram, histogramOf, rangeOf } from '../blocks/shared/histogram.ts'
import { measured } from '../blocks/shared/measured.ts'
import { painter, shownChannels } from '../blocks/shared/paint.ts'
import { type Context, given, imageBytes, ownValue, type Step, wholeArea } from '../blocks/step.ts'
import { Table } from '../blocks/table.ts'
import { blankTile, copyTile } from '../engine/tile.ts'
import type { EngineValue, ImageKind } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import type { OperationJsonObject, OperationJsonValue } from '../operations/descriptor.ts'
import { kept } from './answers.ts'
import { cutTo } from './levels.ts'
import { type FileInput, OpenFile } from './open-file.ts'
import { follow, marked, startOf } from './program.ts'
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
  /** Names of the parameters whose number was found in the image. */
  readonly found: readonly string[]
  /** What the step gives. Omitted when it failed. */
  readonly result?: {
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

function barsOf({ counts, first, width }: Histogram, component: string): ValueHistogram {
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
  return { component, low: (first + low) * width, step: each * width, counts: grouped }
}

/** The picture of a step, in one array. */
function pictureOf(context: Context, step: Step, range: EngineValue<Float64Array>) {
  const { image } = step
  const { width, height } = image
  const channels = shownChannels(image)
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
  steps: readonly ProgramStep[],
  { size = 512, signal: own }: TraceOptions = {},
): AsyncGenerator<StepReport, void, undefined> {
  const { engine } = file
  const signal = combineAbortSignals(file.signal, own)
  const open = file.select.region
  const start = cutTo(file.first, open)
  const { region, skip } = startOf(open, steps)

  /** The largest level that is at most as large as the pictures. */
  const levelFor = async (step: Step, part: typeof region) => {
    const count = levelCount(step.image, size)
    const levels = await file.levels({ count, largest: count - 1, region: part })
    const source = levels.levels[count - 1]
    if (!source) throw invalidInput('This image has no pixels')
    return { source: kept(marked(source.step)), release: levels.release }
  }
  const held: (() => Promise<void>)[] = []

  async function report(step: number, made: Step, before: Step, begun: number) {
    const { block = 'open', definition, values = {}, name } = steps[step - 1] ?? {}
    const context: Context = { step, block, images: new Map() }
    const picture = pictureOf(context, made, rangeOf(context, made))
    const chosen = made.automatic.filter((item) => item.step === step)
    const { factorX: scale } = made.layout
    const exact = scale === start.layout.factorX
    // The bars show what a step read, so that a level can be chosen by eye.
    const read = definition?.parameters.component ? measured(before, values, context) : undefined
    const wanted: EngineValue[] = [
      picture,
      ...(read ? [histogramOf(context, read.image, [read])] : []),
      ...chosen.map(({ value }) => value),
      ...(made.table && exact ? [made.table] : []),
    ]
    file.remember(wanted)
    file.beginRead()
    const [answer] = engine.run([{ values: wanted, signal }])
    const [painted, ...rest] = (await answer) ?? []
    if (!isPicture(painted)) throw invalidInput('The step gave no picture')
    const histogram = rest.find((value) => value instanceof Histogram)
    const table = rest.find((value) => value instanceof Table)
    const numbers = rest.slice(read ? 1 : 0)
    const used: Record<string, OperationJsonValue> = { ...values }
    for (const [i, { parameter }] of chosen.entries()) used[parameter] = Number(numbers[i])
    const { width, height, kind } = made.image
    const [black = 0, white = 1] = painted.used
    return {
      step,
      block,
      ...(name ? { name } : {}),
      used,
      found: chosen.map(({ parameter }) => parameter),
      result: {
        kind,
        width,
        height,
        rgba: painted.rgba,
        ...(shownChannels(made.image) === 1 ? { range: [black, white] as const } : {}),
        scale,
        exact,
        ...(table ? { table } : {}),
      },
      ...(histogram && read ? { histogram: barsOf(histogram, read.component.id) } : {}),
      notes: made.notes.filter((note) => !before.notes.includes(note)),
      milliseconds: performance.now() - begun,
    }
  }

  let step = 0
  let begun = performance.now()
  try {
    const whole = await levelFor(start, open)
    held.push(whole.release)
    yield await report(0, whole.source, { ...whole.source, notes: [] }, begun)
    if (!steps.length) return
    step = 1
    begun = performance.now()
    // A region is read at a larger level, so that its picture is as sharp as the others.
    let first = whole
    if (skip) {
      let cut = start
      for await (const made of follow(steps.slice(0, 1), start)) cut = made
      first = await levelFor(cut, region)
      held.push(first.release)
    }
    let before = first.source
    let index = 0
    for await (const made of follow(steps, first.source, { skip, adapt: kept })) {
      if (index) {
        yield await report(index, made, before, begun)
        step = index + 1
        begun = performance.now()
        before = made
      }
      index++
    }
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

/** Open a file, trace a program and close the file. */
export async function* openTrace(
  input: FileInput,
  steps: readonly ProgramStep[],
  options: TraceOptions = {},
): AsyncGenerator<StepReport, void, undefined> {
  checkTrace(options)
  throwIfAborted(options.signal)
  const file = await OpenFile.open(input)
  try {
    yield* traceOf(file, steps, options)
  } finally {
    await file.close()
  }
}

export function checkTrace({ size = 512 }: TraceOptions) {
  if (!Number.isInteger(size) || size < 64 || size > 2048)
    throw invalidInput('Set "size" to a whole number from 64 to 2048.')
}
