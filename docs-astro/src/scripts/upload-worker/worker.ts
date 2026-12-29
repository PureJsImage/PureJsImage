import { processFile, type Reply, type RequestData } from './library.ts'

const send = (message: Reply) => self.postMessage(message)
export async function receive(data: RequestData) {
  try {
    send(await processFile(data, (stage) => send({ stage })))
  } catch (error) {
    send({ error: error instanceof Error ? error.message : 'This file could not be opened.' })
  }
}
