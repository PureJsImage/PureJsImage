import { BlobSource } from '../../../../src/source.ts'
import { isDedicatedWorkerMessage } from '../worker-message.ts'
import { readLunarData } from './lunar-data.ts'

async function open(file: unknown) {
  if (file === null) {
    const res = await fetch('/demo-data/scientific/lunar/apollo-79221.asdf', {
      integrity: 'sha256-xvQqi/01LeCjKoha95nBz8tMgw3/FcN+w+JXb0drOn8=',
      credentials: 'omit',
    })
    if (!res.ok) throw new Error('Could not download the Apollo sample.')
    const blob = await res.blob()
    if (blob.size !== 428683) throw new Error('The Apollo sample is incomplete.')
    return readLunarData(new BlobSource(blob), true)
  }
  if (!(file instanceof File) || file.size > 20 * 1024 * 1024)
    throw new Error('Choose a BCF up to 20 MiB for the stored spectrum view.')
  return readLunarData(new BlobSource(file), false)
}

globalThis.addEventListener('message', (event: MessageEvent<unknown>) => {
  if (!isDedicatedWorkerMessage(event)) return
  void open(event.data)
    .then((data) =>
      globalThis.postMessage(data, { transfer: [data.pixels.buffer, data.counts.buffer] }),
    )
    .catch((error: unknown) =>
      globalThis.postMessage({
        error: error instanceof Error ? error.message : 'The acquisition could not be opened.',
      }),
    )
})
