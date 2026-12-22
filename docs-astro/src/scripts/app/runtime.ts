// The worker side. Every call of the page is answered here, away from the page.
import { answers, stopAll } from './library.ts'
import type { Calls, Message, Name, Reply } from './protocol.ts'

const running = new Map<number, AbortController>()

const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Bitmaps move to the page. Everything else is copied. */
function bitmapsIn(value: unknown, depth = 0): ImageBitmap[] {
  if (value instanceof ImageBitmap) return [value]
  if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value) || depth > 1)
    return []
  return Object.values(value).flatMap((item) => bitmapsIn(item, depth + 1))
}
const send = (reply: Reply) =>
  globalThis.postMessage(reply, { transfer: bitmapsIn(reply.part ?? reply.give) })

/** Resolves when the last file is open. Other calls wait for it. */
let ready: Promise<unknown> = Promise.resolve()

async function answer<K extends Name>(
  id: number,
  name: K,
  ask: Calls[K]['ask'],
  after: Promise<unknown>,
) {
  const controller = new AbortController()
  running.set(id, controller)
  const { signal } = controller
  try {
    await after
    signal.throwIfAborted()
    const give = await answers[name](ask, signal, (part) => {
      if (!signal.aborted) send({ id, part })
    })
    if (!signal.aborted) send({ id, give })
  } catch (error) {
    if (!signal.aborted) send({ id, error: textOf(error) })
  } finally {
    running.delete(id)
  }
}

export function receive(message: Message) {
  if ('stop' in message) return running.get(message.id)?.abort()
  const { id, name, ask } = message
  if (name !== 'open') return void answer(id, name, ask, ready)
  for (const controller of running.values()) controller.abort()
  ready = answer(id, name, ask, stopAll())
}
