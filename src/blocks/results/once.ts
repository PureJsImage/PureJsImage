import { limitExceeded } from '../../errors.ts'
import { type ImageSink, sinkSignal } from '../../sink.ts'
import type { EntrySink } from '../../writers/entries.ts'

/**
 * Hand out the sink of a caller. When memory runs out, the engine tries a smaller way from the
 * start, and a sink that already has bytes cannot begin again.
 */
export function onceOnly(sink: ImageSink): () => ImageSink
export function onceOnly(sink: ImageSink | undefined): () => ImageSink | undefined
export function onceOnly(sink: ImageSink | EntrySink): () => ImageSink | EntrySink
export function onceOnly(
  sink: ImageSink | EntrySink | undefined,
): () => ImageSink | EntrySink | undefined {
  let used = false
  return () => {
    if (!sink) return
    if (used)
      throw limitExceeded(
        'The memory limit was too small, and the output was already begun. Raise maxWorkingBytes.',
      )
    const mark = <T>(value: T) => {
      used = true
      return value
    }
    if ('put' in sink)
      return {
        put: (name, bytes) => sink.put(mark(name), bytes),
        close: () => sink.close(),
        abort: (reason) => sink.abort(mark(reason)),
      }
    const { patch } = sink
    return {
      [sinkSignal]: (signal) => sink[sinkSignal]?.(signal),
      write: (chunk) => sink.write(mark(chunk)),
      ...(patch ? { patch: (offset, bytes) => patch.call(sink, offset, bytes) } : {}),
      close: () => sink.close(),
      abort: (reason) => sink.abort(mark(reason)),
    }
  }
}
