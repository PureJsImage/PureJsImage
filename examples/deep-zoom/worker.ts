// Runs one view in a worker, so that decoding never blocks the page.
import {
  type ImageView,
  type OpenOptions,
  type Program,
  run,
  type ViewTile,
} from 'purejsimage/blocks'

export interface ViewRequest {
  readonly input: File | string
  readonly program?: Program
  readonly limits?: OpenOptions['limits']
  readonly tileSize?: number
  readonly store?: 'memory' | 'disk'
}
export type Message =
  | { readonly id: number; readonly open: ViewRequest }
  | { readonly id: number; readonly tile: { level: number; x: number; y: number } }
  | { readonly id: number; readonly stop: true }
  | { readonly id: number; readonly close: true }

export type ViewFacts = Omit<ImageView, 'tile' | 'close'>
interface Answer {
  readonly facts?: ViewFacts
  readonly tile?: Pick<ViewTile, 'width' | 'height' | 'rgba'>
}
export interface Reply extends Answer {
  readonly id: number
  readonly error?: string
}

let view: ImageView | undefined
const running = new Map<number, AbortController>()

async function answer(message: Message, signal: AbortSignal): Promise<Answer> {
  if ('open' in message) {
    const { input, program = { version: 1, steps: [] }, limits, tileSize, store } = message.open
    const source = typeof input === 'string' ? new URL(input, location.href) : input
    const chain = await run(source, program, limits ? { limits } : {})
    view = await chain.view({ ...(tileSize ? { tileSize } : {}), ...(store ? { store } : {}) })
    // Functions cannot be sent to the page.
    const { tile, close, ...facts } = view
    return { facts }
  }
  if ('tile' in message && view) {
    const { rgba, width, height } = await view.tile({ ...message.tile, signal })
    // The page makes the bitmap. WebKit can crash or mix up bitmaps that a worker sends.
    return { tile: { width, height, rgba } }
  }
  if ('close' in message) await view?.close()
  return {}
}

addEventListener('message', async ({ data, origin }: MessageEvent<Message>) => {
  // Messages of the page that made this worker have no origin.
  if (origin && origin !== globalThis.origin) return
  const { id } = data
  if ('stop' in data) return running.get(id)?.abort()
  const controller = new AbortController()
  running.set(id, controller)
  try {
    const value = await answer(data, controller.signal)
    postMessage({ id, ...value }, { transfer: value.tile ? [value.tile.rgba.buffer] : [] })
  } catch (error) {
    postMessage({ id, error: error instanceof Error ? error.message : String(error) })
  } finally {
    running.delete(id)
  }
})
