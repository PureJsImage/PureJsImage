// Runs one view in a worker, so that decoding never blocks the page.
import { type ImageView, type OpenOptions, type Program, run } from 'purejsimage/blocks'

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
export interface BitmapTile {
  readonly width: number
  readonly height: number
  readonly bitmap: ImageBitmap
}
interface Answer {
  readonly facts?: ViewFacts
  readonly tile?: BitmapTile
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
    const bitmap = await createImageBitmap(new ImageData(rgba, width, height))
    return { tile: { width, height, bitmap } }
  }
  if ('close' in message) await view?.close()
  return {}
}

addEventListener('message', async ({ data }: MessageEvent<Message>) => {
  const { id } = data
  if ('stop' in data) return running.get(id)?.abort()
  const controller = new AbortController()
  running.set(id, controller)
  try {
    const value = await answer(data, controller.signal)
    postMessage({ id, ...value }, { transfer: value.tile ? [value.tile.bitmap] : [] })
  } catch (error) {
    postMessage({ id, error: error instanceof Error ? error.message : String(error) })
  } finally {
    running.delete(id)
  }
})
