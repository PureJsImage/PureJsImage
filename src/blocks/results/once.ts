import { limitExceeded } from '../../errors.ts'
import { type ImageSink, sinkSignal } from '../../sink.ts'

const begun = new WeakSet<ImageSink>()
const numbers = new WeakMap<ImageSink, number>()
let last = 0

/** Tells two sinks apart, so that each of them gets its own file. */
export function numberOf(sink: ImageSink): number {
  const number = numbers.get(sink) ?? ++last
  numbers.set(sink, number)
  return number
}

/** Pass everything on to `sink`, except for what `change` replaces. */
const passOn = (sink: ImageSink, change: Partial<ImageSink>): ImageSink => {
  const { patch } = sink
  return {
    [sinkSignal]: (signal) => sink[sinkSignal]?.(signal),
    write: (chunk) => sink.write(chunk),
    ...(patch ? { patch: (offset, bytes) => patch.call(sink, offset, bytes) } : {}),
    close: () => sink.close(),
    abort: (reason) => sink.abort(reason),
    ...change,
  }
}

/**
 * Hand out the sink of a caller. When memory runs out, the engine tries a smaller way from the
 * start, and a sink that already has bytes cannot begin again.
 */
export function onceOnly(sink: ImageSink | undefined): () => ImageSink | undefined {
  return () => {
    if (!sink) return
    if (begun.has(sink))
      throw limitExceeded(
        'The memory limit was too small, and the output was already begun. Raise maxWorkingBytes.',
      )
    const mark = () => begun.add(sink)
    return passOn(sink, {
      write(chunk) {
        mark()
        return sink.write(chunk)
      },
      abort(reason) {
        mark()
        return sink.abort(reason)
      },
    })
  }
}

export interface HeldSink {
  readonly sink: ImageSink
  /** Close the file, or abort it when something else fails, such as an `expect` step. */
  after<T>(answer: Promise<T>): Promise<T>
}
const held = new WeakMap<object, HeldSink>()

/**
 * The sink of one request, also when it is tried again. A file that is written stays open until the
 * answer is known.
 */
export function heldSink(request: object, sink: ImageSink): HeldSink {
  const known = held.get(request)
  if (known) return known
  let written = false
  const made: HeldSink = {
    sink: passOn(sink, {
      async close() {
        written = true
      },
    }),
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
