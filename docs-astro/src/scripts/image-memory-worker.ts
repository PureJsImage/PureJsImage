import type { ManagedMemory } from '../../../src/convert/index.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'

export type Action = 'collect' | 'drain' | 'reference'
export type Resize = { action: Action; file: Blob; maxManagedBytes: number; width: number }
export type Reply =
  | { type: 'plans'; collect: ManagedMemory; drain: ManagedMemory; source: string }
  | { type: 'done'; digest: string; bytes: number; dimensions: string; preview?: Blob }
  | { type: 'error'; message: string; refused: boolean }

const send = (message: Reply) => self.postMessage(message)
self.onmessage = async (event: MessageEvent<Resize>) => {
  if (!isDedicatedWorkerMessage(event)) return
  try {
    await resize(event.data)
  } catch (error) {
    const refused =
      error instanceof Error &&
      'details' in error &&
      typeof error.details === 'object' &&
      error.details !== null &&
      'limit' in error.details &&
      'bytesWritten' in error.details &&
      error.details.limit === 'maxManagedBytes' &&
      error.details.bytesWritten === 0
    send({
      type: 'error',
      refused,
      message: error instanceof Error ? error.message : 'Resize failed.',
    })
  }
}

async function resize({ file, action, maxManagedBytes, width }: Resize) {
  const header = new Uint8Array(await file.slice(0, 3).arrayBuffer())
  if (header[0] !== 255 || header[1] !== 216 || header[2] !== 255)
    throw Error('Choose a JPEG file.')
  const [{ convert, explainConvert }, { IncrementalSha256 }] = await Promise.all([
    import('../../../src/convert/index.ts'),
    import('../../../src/source-identity.ts'),
  ])
  const recipe = { format: 'jpeg', width, quality: 80 } as const
  const options = {
    maxManagedBytes,
    limits: { maxPixels: 32_000_000, maxInputBytes: 32 * 1024 * 1024 },
  }
  if (action === 'collect') {
    const plan = await explainConvert(file, recipe, options)
    if (plan.width * plan.height > 4_000_000)
      throw Error('Choose a smaller width. The preview limit is 4 MP.')
    const collect = plan.managedMemory
    const { managedMemory: drain } = await explainConvert(file, recipe, {
      ...options,
      destination: 'sink',
    })
    if (!collect || !drain) throw Error('No JPEG memory plan is available.')
    const source = plan.reads.region
    send({
      type: 'plans',
      collect,
      drain,
      source: `${source.width} × ${source.height} JPEG · ${file.size.toLocaleString('en-US')} bytes`,
    })
  }
  const hash = new IncrementalSha256()
  if (action === 'drain') {
    let bytes = 0
    const result = await convert(file, recipe, {
      ...options,
      sink: {
        async write(chunk: Uint8Array) {
          hash.update(chunk)
          bytes += chunk.length
        },
        async abort() {},
        async close() {},
      },
    })
    send({
      type: 'done',
      digest: hash.digest(),
      bytes,
      dimensions: `${result.width} × ${result.height}`,
    })
  } else {
    const result = await convert(file, recipe, options)
    hash.update(result.bytes)
    const preview = new Blob([Uint8Array.from(result.bytes)], { type: 'image/jpeg' })
    send({
      type: 'done',
      dimensions: `${result.width} × ${result.height}`,
      digest: hash.digest(),
      bytes: result.bytes.length,
      preview,
    })
  }
}
