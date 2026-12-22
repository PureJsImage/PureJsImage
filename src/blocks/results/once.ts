import { limitExceeded } from '../../errors.ts'
import { type ImageSink, sinkSignal } from '../../sink.ts'
import type { EntrySink } from '../../writers/entries.ts'

type Target = ImageSink | EntrySink

const begun = new WeakSet<Target>()
const numbers = new WeakMap<Target, number>()
let last = 0

/** Tells two sinks apart, so that each of them gets its own file. */
export function numberOf(sink: Target): number {
  const number = numbers.get(sink) ?? ++last
  numbers.set(sink, number)
  return number
}

/** Pass everything on to `sink`, and call `mark` before the first bytes or the end. */
function passOn(sink: Target, mark: () => void, close = () => sink.close()): Target {
  const abort = (reason: unknown) => {
    mark()
    return sink.abort(reason)
  }
  if ('put' in sink)
    return {
      put(name, bytes) {
        mark()
        return sink.put(name, bytes)
      },
      close,
      abort,
    }
  const { patch } = sink
  return {
    [sinkSignal]: (signal) => sink[sinkSignal]?.(signal),
    write(chunk) {
      mark()
      return sink.write(chunk)
    },
    ...(patch ? { patch: (offset, bytes) => patch.call(sink, offset, bytes) } : {}),
    close,
    abort,
  }
}

/**
 * Hand out the sink of a caller. When memory runs out, the engine tries a smaller way from the
 * start, and a sink that already has bytes cannot begin again.
 */
export function onceOnly(sink: ImageSink): () => ImageSink
export function onceOnly(sink: ImageSink | undefined): () => ImageSink | undefined
export function onceOnly(sink: Target): () => Target
export function onceOnly(sink: Target | undefined): () => Target | undefined {
  return () => {
    if (!sink) return
    if (begun.has(sink))
      throw limitExceeded(
        'The memory limit was too small, and the output was already begun. Raise maxWorkingBytes.',
      )
    return passOn(sink, () => begun.add(sink))
  }
}

export interface HeldSink {
  readonly sink: Target
  /** Close the file, or abort it when something else fails, such as an `expect` step. */
  after<T>(answer: Promise<T>): Promise<T>
}
const held = new WeakMap<object, HeldSink>()

/**
 * The sink of one request, also when it is tried again. A file or a folder that is written stays
 * open until the answer is known.
 */
export function heldSink(request: object, sink: Target): HeldSink {
  const known = held.get(request)
  if (known) return known
  let written = false
  const made: HeldSink = {
    sink: passOn(
      sink,
      () => {},
      async () => {
        written = true
      },
    ),
    async after(answer) {
      try {
        const value = await answer
        if (written) await sink.close()
        return value
      } catch (error) {
        // The first problem says more than a sink that cannot take its file back.
        if (written) await sink.abort(error).catch(() => {})
        throw error
      }
    },
  }
  held.set(request, made)
  return made
}
