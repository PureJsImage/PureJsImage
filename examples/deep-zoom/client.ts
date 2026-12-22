// The page side of worker.ts. It has the same `tile` as a view, and gives bitmaps.
import type { ImageView } from 'purejsimage/blocks'
import type { ViewRequest } from './worker.ts'

export interface Place {
  readonly level: number
  readonly x: number
  readonly y: number
  readonly signal?: AbortSignal
}
export interface BitmapTile {
  readonly width: number
  readonly height: number
  readonly bitmap: ImageBitmap
}
export type ViewFacts = Omit<ImageView, 'tile' | 'close'>
export interface WorkerView extends ViewFacts {
  tile(place: Place): Promise<BitmapTile>
  close(): Promise<void>
}
interface Reply {
  readonly id: number
  readonly value: unknown
  readonly error?: string
}

export async function openView(worker: Worker, request: ViewRequest): Promise<WorkerView> {
  const waiting = new Map<number, (reply: Reply) => void>()
  let last = 0
  worker.addEventListener('message', ({ data }: MessageEvent<Reply>) => {
    const reply = waiting.get(data.id)
    waiting.delete(data.id)
    reply?.(data)
  })
  function ask(message: object, signal?: AbortSignal) {
    const id = ++last
    return new Promise<unknown>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason)
      const stop = () => {
        waiting.delete(id)
        worker.postMessage({ id, stop: true })
        reject(signal?.reason)
      }
      signal?.addEventListener('abort', stop, { once: true })
      waiting.set(id, ({ value, error }) => {
        signal?.removeEventListener('abort', stop)
        if (error === undefined) resolve(value)
        else reject(new Error(error))
      })
      worker.postMessage({ id, ...message })
    })
  }
  const facts = (await ask({ open: request })) as ViewFacts
  return {
    ...facts,
    tile: async ({ signal, level, x, y }) =>
      (await ask({ tile: { level, x, y } }, signal)) as BitmapTile,
    async close() {
      await ask({ close: true })
      worker.terminate()
    },
  }
}
