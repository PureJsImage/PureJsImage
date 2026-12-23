// The worker side. Every call of the page is answered here, away from the page.
import { answers, stopAll } from './library.ts'
import type { Calls, Message, Name, Reply } from './protocol.ts'

const running = new Map<number, AbortController>()

const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const send = (reply: Reply) => globalThis.postMessage(reply)

/** Resolves when the last file is open. Other calls wait for it. */
let ready: Promise<unknown> = Promise.resolve()

async function answer<K extends Name>(
  id: number,
  name: K,
  ask: Calls[K]['ask'],
  after: Promise<unknown>,
) {
  const controller = new AbortController()
  // A new file stops the calls about the one before. The page needs its blocks with every file.
  if (name !== 'describe') running.set(id, controller)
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
