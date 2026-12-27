import type {
  ImageInput,
  Inspection,
  InspectionOptions,
  OpenView,
  OpenViewOptions,
} from 'purejsimage/browser'
import type { PreviewOptions, PreviewResult } from 'purejsimage/inspect'
import type { DrawnPage, OpenOptions, PdfPages } from 'purejsimage/pdf-pages'
import { findWords, showPage } from './look-pdf.ts'
import { LookProblem, type LookRequest, requestOf } from './look-request.ts'
import { type PictureSize, tokensOf, widthFor } from './look-size.ts'
import { answerText, clean, count, describe, hiddenIn, inFields, wayBack } from './look-text.ts'

// Only offer the scan options with versions of core that can read them.
export type ScanOptions = Pick<OpenOptions, Extract<keyof OpenOptions, 'words' | 'hiddenWords'>>

export interface LookOptions extends PictureSize, ScanOptions {
  /** Longest time for one call in milliseconds. Default 30,000. */
  readonly timeLimit?: number
  /**
   * What one call may read and decode. The defaults are those of `inspect`. When you set `maxPixels`
   * or `maxDecodedBytes`, it counts the whole image, also for a zoom.
   */
  readonly limits?: NonNullable<InspectionOptions['limits']>
  /** Set to false for a model that takes no pictures. It then gets the text only. */
  readonly pictures?: boolean
  /**
   * Keep the last image open for this many milliseconds, so that a zoom is quick. It can hold more
   * than 100 MB for a large photo. Default 0.
   */
  readonly keepOpen?: number
}

export interface LookPicture {
  readonly bytes: Uint8Array
  readonly mimeType: 'image/png' | 'image/jpeg'
  readonly width: number
  readonly height: number
  /** An estimate, at one token for 28 x 28 pixels. */
  readonly tokens: number
}

export interface LookAnswer {
  readonly text: string
  readonly picture?: LookPicture
  /** Nothing was shown. The text says why, and what to do next. */
  readonly failed?: true
}

/** A path in Node.js, or bytes. */
type Openable = string | ImageInput

/** A file that a host allows. */
export interface LookFile<Input = Openable> {
  readonly input: Input
  /** The last part of the path. Leave it out when `input` names the file better. */
  readonly name?: string
  /** Another value when the file changes. Without it the file is not kept open. */
  readonly version?: string | object
  /** Other files that this one can need, such as the data file of a header. */
  readonly companions?: NonNullable<InspectionOptions['companions']>
  /** Whether the name still leads to the same file. A host with a folder checks it after reading. */
  unchanged?(): Promise<boolean>
}

/** The parts of `purejsimage` that the tool uses. A host loads them when the tool runs. */
export interface LookLibrary<Input> {
  inspect(input: Input, options: InspectionOptions): Promise<Inspection>
  openView(input: Input | DrawnPage, options: OpenViewOptions): Promise<OpenView>
  preview(input: Input, options: PreviewOptions): Promise<PreviewResult>
  openPdfPages(
    input: Input,
    options: Pick<InspectionOptions, 'limits' | 'signal'> & ScanOptions,
  ): Promise<PdfPages>
}

/** One call: the file, the request and the limits. */
export interface Call<Input = Openable> {
  readonly file: LookFile<Input>
  readonly name: string
  readonly library: LookLibrary<Input>
  readonly request: LookRequest
  readonly options: LookOptions
  readonly size: PictureSize
  readonly signal: AbortSignal
  /** When the search in a long PDF should stop, as `performance.now()`. */
  readonly until: number
}

export interface LookHost<Input> {
  /** Find a file by the path that the model gave. Throw a LookProblem when it is not allowed. */
  file(path: string, signal: AbortSignal): Promise<LookFile<Input>>
  readonly library: LookLibrary<Input>
}

/** The picture alone, without the other fields of a result. */
export const pictureOf = ({
  bytes,
  mimeType,
  width,
  height,
  tokens,
}: LookPicture): LookPicture => ({
  bytes,
  mimeType,
  width,
  height,
  tokens,
})

/** What every call of the library gets. */
export const common = ({
  file,
  options,
}: Call): Pick<InspectionOptions, 'name' | 'companions' | 'limits'> => ({
  ...(file.name ? { name: file.name } : {}),
  ...(file.companions ? { companions: file.companions } : {}),
  ...(options.limits ? { limits: options.limits } : {}),
})

const tooLarge = (name: string, size: string, most: number) =>
  new LookProblem(
    `${name} has ${size}, and "limits" of this tool allows ${count(most)}. Ask the person for a smaller file, or to raise "limits" of this tool.`,
  )

/**
 * Core holds photos and PDF files to the limits that a host sets. Its readers for TIFF, DICOM, FITS
 * and others read parts of a file and do not look at these three.
 */
async function checkImage(call: Call, { datasets }: Inspection) {
  const { file, name, library, request, options, signal } = call
  const { maxPixels = Infinity, maxDecodedBytes = Infinity } = options.limits ?? {}
  if (maxPixels === Infinity && maxDecodedBytes === Infinity) return
  const { dataset } = request
  let image =
    dataset === undefined
      ? (datasets.find(({ role }) => role === 'main') ?? datasets[0])
      : datasets.find(({ index }) => index === dataset)
  // An inspection lists 40 images at a time.
  if (!image && dataset !== undefined)
    image = (await library.inspect(file.input, { ...common(call), dataset, signal })).datasets[0]
  const { width = 0, height = 0, components, sampleType = 'uint8' } = image ?? {}
  const pixels = width * height
  if (pixels > maxPixels) throw tooLarge(name, `${count(pixels)} pixels`, maxPixels)
  const bits = Number(/\d+$/u.exec(sampleType)?.[0])
  const bytes = pixels * (components?.length ?? 1) * (bits / 8)
  if (bytes > maxDecodedBytes)
    throw tooLarge(name, `${count(bytes)} bytes when it is decoded`, maxDecodedBytes)
}

/** The image that the request names, as options of the library. */
function choiceOf({ dataset, plane, range }: LookRequest) {
  const { frame, channel, component, axes, ...at } = plane
  const index = (text: string, name: string) => {
    if (!/^\d{1,9}$/u.test(text))
      throw new LookProblem(
        `Set "${name}" in "plane" to a whole number from 0, such as "${name}=0".`,
      )
    return Number(text)
  }
  const [across, down, ...more] = axes?.split(/[:/]/u) ?? []
  if (axes !== undefined && (!across || !down || more.length))
    throw new LookProblem('Name two axes, first the one that runs across, such as "axes=x:z".')
  const positions = Object.entries(at).map(([axis, text]) => [axis, index(text, axis)] as const)
  return {
    ...(dataset === undefined ? {} : { dataset }),
    ...(positions.length ? { at: Object.fromEntries(positions) } : {}),
    ...(frame === undefined ? {} : { frame: index(frame, 'frame') }),
    // OpenEXR names its channels.
    ...(channel === undefined
      ? {}
      : { channel: /^\d+$/u.test(channel) ? Number(channel) : channel }),
    ...(component === undefined ? {} : { component: index(component, 'component') }),
    ...(across && down ? { axes: [across, down] as const } : {}),
    ...(range ? { range } : {}),
  }
}

interface Axis {
  readonly axis: string
  readonly length: number
}

/** What the library says when a file holds several images or planes, and none is the obvious one. */
function openChoice(error: unknown) {
  if (!(error instanceof Error) || !('code' in error) || !('choices' in error)) return
  const { code, choices, message } = error
  if (typeof code !== 'string' || !code.startsWith('CHOOSE_') || !Array.isArray(choices)) return
  const axes = choices.filter(
    (item): item is Axis => typeof item?.axis === 'string' && typeof item.length === 'number',
  )
  return { message, axes }
}

/** The library shows position 0 of a short stack, and says so. The first plane is often empty. */
const unchosenAxes = (hidden: string): Axis[] =>
  hidden.includes('none was chosen')
    ? [...hidden.matchAll(/(\d+) positions along ([\w-]+)/gu)].map(([, length, axis = '']) => ({
        axis,
        length: Number(length),
      }))
    : []

const planeText = (plane: Readonly<Record<string, string | number>>) =>
  Object.entries(plane)
    .map(([axis, index]) => `${axis}=${index}`)
    .join(',')

const longestOf = (axes: readonly Axis[]) =>
  axes.reduce((longest, axis) => (axis.length > longest.length ? axis : longest))

/** Several planes in one picture, so that the agent or the person can choose one by looking. */
async function planesPicture(call: Call, axes: readonly Axis[], info: Inspection) {
  const { file, library, request, options, size, signal } = call
  if (options.pictures === false) return
  const longest = longestOf(axes)
  const cells = Math.min(9, longest.length)
  // The library uses the same grid.
  const columns = Math.ceil(Math.sqrt(cells))
  const rows = Math.ceil(cells / columns)
  const { width = 1, height = 1 } =
    info.datasets.find(({ index }) => index === (request.dataset ?? 0)) ?? {}
  // Planes of a small size are enlarged, because a model sees little in a few pixels.
  const across = columns * width
  const down = rows * height
  const wide = Math.max(
    columns * 32,
    Math.min(
      Math.max(across, 640),
      widthFor(across, down, { maxEdge: 1092, maxTokens: 1092, ...size }),
    ),
  )
  const others = axes.filter((item) => item !== longest)
  const { range, ...chosen } = choiceOf(request)
  const { bytes, mimeType, sheet, ...drawn } = await library.preview(file.input, {
    ...common(call),
    ...chosen,
    ...(range ? { range } : {}),
    signal,
    at: { ...chosen.at, ...Object.fromEntries(others.map(({ axis }) => [axis, 0])) },
    contactSheet: { axis: longest.axis, count: cells },
    width: wide,
    height: Math.max(rows * 32, Math.round((wide * down) / across)),
    format: 'jpeg',
    quality: 85,
  })
  if (!sheet) return
  const lines = new Map<number, string[]>()
  for (const { label, missing, area } of sheet.cells) {
    const line = lines.get(area.y) ?? []
    line.push(missing ? `${label} (no values)` : label)
    lines.set(area.y, line)
  }
  const labels = [...lines.values()].map((line) => line.join(' ')).join(' | ')
  const fixed = planeText({
    ...request.plane,
    ...Object.fromEntries(others.map(({ axis }) => [axis, 0])),
  })
  return {
    picture: { bytes, mimeType, ...drawn, tokens: tokensOf(drawn.width, drawn.height) },
    text: `The picture shows ${sheet.cells.length < longest.length ? `${sheet.cells.length} of ${count(longest.length)}` : 'all'} positions along ${longest.axis}${fixed && `, at ${fixed}`}. Row by row, from left to right: ${labels}. Each one has its own black and white, so do not compare how bright they are.`,
  }
}

/** Ask for a plane. This is an answer, not an error: the file is fine. */
async function choosePlane(
  call: Call,
  axes: readonly Axis[],
  info: Inspection,
): Promise<LookAnswer> {
  const ranges = axes.map(({ axis, length }) => `${axis} 0 to ${length - 1}`)
  const longest = longestOf(axes)
  // A call has to name every axis again, also the ones that this call has chosen.
  const example = planeText({
    ...call.request.plane,
    ...Object.fromEntries(axes.map((item) => [item.axis, item === longest ? item.length >> 1 : 0])),
  })
  const planes = await planesPicture(call, axes, info).catch((failure) => {
    if (call.signal.aborted) throw failure
    return undefined
  })
  return {
    text: answerText([
      describe(call.name, info, call.request.dataset),
      `This file has several planes, and it does not say which one is meant: ${ranges.join(', ')}. If the task does not say it either, ask the person. Then call again with "plane", such as "${example}".`,
      planes?.text,
    ]),
    ...(planes ? { picture: pictureOf(planes.picture) } : {}),
  }
}

/** Reject at once when the signal is aborted, also when the work does not look at it. */
const orAborted = <T>(work: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })

/** The last image that was opened, for a zoom that follows. */
interface Kept {
  readonly version: LookFile['version']
  readonly key: string
  readonly view: OpenView
  readonly stop: AbortController
  timer?: ReturnType<typeof setTimeout>
}

export class Look<Input extends Openable> {
  readonly #host: LookHost<Input>
  #kept: Kept | undefined
  /** Calls wait for each other. JavaScript has one thread, and each open image needs memory. */
  #last: Promise<unknown> = Promise.resolve()

  constructor(host: LookHost<Input>) {
    this.#host = host
  }

  /** Answer one tool call. It rejects only when `signal` of the host is aborted. */
  async look(input: unknown, options: LookOptions = {}, host?: AbortSignal): Promise<LookAnswer> {
    const before = this.#last
    let end = () => {}
    this.#last = new Promise<void>((resolve) => {
      end = resolve
    })
    if (host) {
      await orAborted(before, host).catch((error) => {
        before.then(end)
        throw error
      })
    } else await before
    const { timeLimit = 30_000 } = options
    const stop = new AbortController()
    const cancel = () => stop.abort(host?.reason)
    if (host?.aborted) cancel()
    host?.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(() => stop.abort(new LookProblem('time limit')), timeLimit)
    const work = this.#answer(input, options, stop.signal, performance.now() + 0.6 * timeLimit)
    // The next call starts when this one has let go of its memory.
    work.then(end, end)
    try {
      // The answer comes in time, even when a long step of the library sees the signal later.
      return await orAborted(work, stop.signal)
    } catch (error) {
      host?.throwIfAborted()
      if (stop.signal.aborted)
        return failed(
          `Stopped after ${count(timeLimit / 1000)} seconds, the time limit of this tool. The same call would stop again. Look at one page, one dataset or one plane, or tell the person that this file takes too long here.`,
        )
      return failed(messageOf(error))
    } finally {
      clearTimeout(timer)
      host?.removeEventListener('abort', cancel)
    }
  }

  async #answer(
    input: unknown,
    options: LookOptions,
    signal: AbortSignal,
    until: number,
  ): Promise<LookAnswer> {
    const request = requestOf(input)
    signal.throwIfAborted()
    const file = await orAborted(
      this.#host.file(request.path, signal).catch((error: unknown) => {
        // An error of the app can hold secrets, such as an address with a key.
        if (signal.aborted || error instanceof LookProblem) throw error
        throw new LookProblem(
          'The app that runs this tool could not open the file. Tell the person, or try another file.',
        )
      }),
      signal,
    )
    const { library } = this.#host
    const { maxEdge, maxTokens } = options
    const name = clean(file.name ?? request.path.replace(/^.*[\\/](?=[^\\/])/u, ''))
    const call: Call<Input> = {
      file,
      name,
      library,
      request,
      options,
      size: { ...(maxEdge ? { maxEdge } : {}), ...(maxTokens ? { maxTokens } : {}) },
      signal,
      until,
    }
    const info = await library.inspect(file.input, { ...common(call), signal })
    if (!info.datasets.length && !info.image && !info.pdf) throw unreadable(name, info)
    const { maxInputBytes = Infinity } = options.limits ?? {}
    // The pixels can be in a second file, next to a small header.
    const largest = Math.max(info.byteLength, ...info.resources.map(({ byteLength }) => byteLength))
    if (largest > maxInputBytes) throw tooLarge(name, `${count(largest)} bytes`, maxInputBytes)
    const answer = await this.#show(call, info)
    if (file.unchanged && !(await file.unchanged())) {
      await this.close()
      throw new LookProblem('This file changed while the tool read it. Call again.')
    }
    return answer
  }

  async #show(call: Call<Input>, info: Inspection): Promise<LookAnswer> {
    const { name, request } = call
    const { page, find } = request
    if (info.pdf && request.dataset === undefined) {
      await this.close()
      return find ? findWords(call, info, info.pdf) : showPage(call, info, info.pdf)
    }
    if (find || page !== undefined)
      throw new LookProblem(
        `"${find ? 'find' : 'page'}" is for PDF files, and ${name} is ${info.format ?? 'another format'}. Leave it out to see the picture.`,
      )
    await checkImage(call, info)
    return this.#view(call, info)
  }

  /** An image that is not a page. */
  async #view(call: Call<Input>, info: Inspection): Promise<LookAnswer> {
    const { file, name, request, options, signal } = call
    let kept: Kept
    try {
      kept = await this.#open(call)
    } catch (error) {
      const choice = signal.aborted ? undefined : openChoice(error)
      if (!choice) throw error
      if (choice.axes.length) return choosePlane(call, choice.axes, info)
      return {
        text: answerText([
          describe(name, info),
          `${inFields(choice.message)} If the task does not say which one, ask the person.`,
        ]),
      }
    }
    const { view, stop } = kept
    const cancel = () => stop.abort(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const shown = request.zoom ? await view.zoom(request.zoom) : view.overview
      const axes = request.zoom ? [] : unchosenAxes(shown.hidden)
      if (axes.length) return await choosePlane(call, axes, info)
      // A note about a choice that was left open comes first. The rest says what is too small.
      const hidden = hiddenIn(shown)
      const [open = ''] =
        /The (?:file|image) has [^.]*, and none was chosen\.[^.]*\.[^.]*\./u.exec(hidden) ?? []
      const { width, height } = shown.region
      const all = width === view.width && height === view.height
      const more =
        shown.scale > 1 || !all
          ? `Zoom: call again with "zoom": [x, y, width, height] in pixels of the file. Up to ${count(view.fullSizeEdge)} x ${count(view.fullSizeEdge)} pixels come at full size.`
          : undefined
      return {
        text: answerText([
          !request.zoom && describe(name, info, request.dataset),
          open,
          `Picture: ${shown.width} x ${shown.height} pixels. ${inFields(shown.shows)}`,
          `Not visible: ${hidden.replace(open, '').trim()}`,
          wayBack(shown.position),
          more,
          ...view.notes.map((note) => `Note: ${inFields(note)}`).filter((note) => note.length > 8),
        ]),
        ...(options.pictures === false ? {} : { picture: pictureOf(shown) }),
      }
    } finally {
      signal.removeEventListener('abort', cancel)
      const { keepOpen = 0 } = options
      if (keepOpen && file.version && !stop.signal.aborted) {
        const timer = setTimeout(() => void this.close(), keepOpen)
        if (typeof timer === 'object') timer.unref()
        kept.timer = timer
      } else await this.close()
    }
  }

  async #open(call: Call<Input>): Promise<Kept> {
    const { file, library, request, options, size, signal } = call
    const choice = choiceOf(request)
    const key = JSON.stringify([choice, size, options.limits])
    if (file.version && this.#kept?.version === file.version && this.#kept.key === key) {
      clearTimeout(this.#kept.timer)
      return this.#kept
    }
    await this.close()
    // A view closes with the signal that opened it. A kept one outlives the signal of this call.
    const stop = new AbortController()
    const cancel = () => stop.abort(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const view = await library.openView(file.input, {
        ...common(call),
        ...choice,
        ...size,
        signal: stop.signal,
      })
      this.#kept = { version: file.version, key, view, stop }
      return this.#kept
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  /** Close the image that is kept open. */
  async close() {
    const kept = this.#kept
    this.#kept = undefined
    if (!kept) return
    clearTimeout(kept.timer)
    await kept.view.close()
  }
}

const failed = (text: string): LookAnswer => ({ text: answerText([text]), failed: true })

const nextSteps: Readonly<Record<string, string>> = {
  TRUNCATED_INPUT: 'The file is incomplete. Ask the person for a complete copy.',
  LIMIT_EXCEEDED:
    'The file is larger than this tool may open. Ask the person for a smaller file, or to raise "limits" of this tool.',
}

/** Codes of the library, such as `INVALID_INPUT`. Those of Node.js are `EIO` or `ERR_INVALID_URL`. */
const codeOf = (error: unknown) =>
  error instanceof Error &&
  'code' in error &&
  typeof error.code === 'string' &&
  /^(?!ERR_)[A-Z]+_[A-Z_]+$/u.test(error.code)
    ? error.code
    : undefined

/**
 * Every error becomes an answer. Messages of the library say what to change. Others can come from the
 * app or the storage behind a file, so they stay out of the answer.
 */
export function messageOf(error: unknown) {
  if (error instanceof LookProblem) return error.message
  const code = codeOf(error)
  const foreign =
    error instanceof Error &&
    error.name === 'StepError' &&
    error.cause !== undefined &&
    !codeOf(error.cause)
  if (!(error instanceof Error) || !code || foreign)
    return 'This file could not be shown. It can be damaged, or it could not be read to its end. Tell the person, or try another file.'
  const { message } = error
  const advice = /\b(?:set|choose|use|save|ask|raise)\b/iu.test(message)
    ? ''
    : (nextSteps[code] ?? '')
  return inFields(`${message.trim().replace(/[^.!?]$/u, '$&.')} ${advice}`).trim()
}

function unreadable(name: string, { status, message = '', format, required }: Inspection) {
  if (status === 'unsupported' && !format)
    return new LookProblem(
      `${name} is not an image, PDF or scientific file that this tool knows. For text, use a tool that reads text. If it should be an image, it can be damaged or have the wrong content.`,
    )
  const needed = required?.length ? ` It needs: ${required.join(', ')}.` : ''
  return new LookProblem(
    `${name}${format ? ` (${format})` : ''} does not open. ${inFields(message)}${needed}`,
  )
}
