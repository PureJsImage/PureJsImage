import { position, processFile, type Reply, type RequestData, warm } from './library.ts'

const send = (message: Reply) => self.postMessage(message)
export async function receive(data: RequestData | { reveal: File } | { warm: string }) {
  if ('warm' in data) {
    await warm(data.warm).catch(() => undefined)
    return
  }
  try {
    if ('reveal' in data) {
      self.postMessage({ point: await position(data.reveal) })
      return
    }
    send(await processFile(data, (stage) => send({ stage }), send))
  } catch (error) {
    send({ error: error instanceof Error ? error.message : 'This file could not be opened.' })
  }
}
