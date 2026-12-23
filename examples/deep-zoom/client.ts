// The page side of worker.ts. It has the same `tile` as a view, and gives bitmaps.
import type { Reply, ViewFacts, ViewRequest } from './worker.ts'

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
export interface WorkerView extends ViewFacts {
  tile(place: Place): Promise<BitmapTile>
  close(): Promise<void>
}

export async function openView(worker: Worker, request: ViewRequest): Promise<WorkerView> {
  const waiting = new Map<number, (reply: Reply) => void>()
  let last = 0
  worker.addEventListener('message', ({ data }: MessageEvent<Reply>) => {
    const reply = waiting.get(data.id)
    waiting.delete(data.id)
    reply?.(data)
  })
  worker.addEventListener('error', ({ message }) => {
    const error = message || 'The worker could not start.'
    for (const [id, reply] of waiting) reply({ id, error })
    waiting.clear()
  })
  function ask(message: object, signal?: AbortSignal) {
    const id = ++last
    return new Promise<Reply>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason)
      const stop = () => {
        waiting.delete(id)
        worker.postMessage({ id, stop: true })
        reject(signal?.reason)
      }
      signal?.addEventListener('abort', stop, { once: true })
      waiting.set(id, (reply) => {
        signal?.removeEventListener('abort', stop)
        if (reply.error === undefined) resolve(reply)
        else reject(new Error(reply.error))
      })
      worker.postMessage({ id, ...message })
    })
  }
  const { facts } = await ask({ open: request })
  if (!facts) throw new Error('The worker opened no view.')
  return {
    ...facts,
    async tile({ signal, level, x, y }) {
      const { tile } = await ask({ tile: { level, x, y } }, signal)
      if (!tile) throw new Error('The worker made no tile.')
      const { rgba, width, height } = tile
      const bitmap = await createImageBitmap(new ImageData(rgba, width, height))
      return { width, height, bitmap }
    },
    async close() {
      await ask({ close: true })
      worker.terminate()
    },
  }
}
