import type { ManagedMemory } from '../../../src/convert/index.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'

export type Action = 'collect' | 'drain' | 'reference'
export type Resize = {
  action: Action
  file: Blob
  maxManagedBytes: number
  width: number
  fixed?: { height: number; maxBytes: number }
}
export type Reply =
  | {
      type: 'plans'
      collect: ManagedMemory
      drain: ManagedMemory
      source: string
      recipe: string
      format: string
    }
  | { type: 'done'; digest: string; bytes: number; dimensions: string; preview?: Blob }
  | { type: 'error'; message: string; refused: boolean; required?: number }

const send = (message: Reply) => self.postMessage(message)
self.onmessage = async (event: MessageEvent<Resize>) => {
  if (!isDedicatedWorkerMessage(event)) return
  try {
    await resize(event.data)
  } catch (error) {
    const details = error instanceof Error && 'details' in error ? error.details : undefined
    const refused =
      typeof details === 'object' &&
      details !== null &&
      'limit' in details &&
      details.limit === 'maxManagedBytes' &&
      'bytesWritten' in details &&
      details.bytesWritten === 0
    const message = error instanceof Error ? error.message : 'Resize failed.'
    send({
      type: 'error',
      refused,
      ...(refused &&
        'required' in details &&
        typeof details.required === 'number' && { required: details.required }),
      message: message.includes('tolerantDecoding')
        ? 'This JPEG is damaged. Choose an intact copy or select a sample.'
        : message,
    })
  }
}

async function resize({ file, action, maxManagedBytes, width, fixed }: Resize) {
  const header = new Uint8Array(await file.slice(0, 8).arrayBuffer())
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => header[i] === byte)
  if (png && fixed) throw Error('Clear the JPEG height and file limit to resize a PNG.')
  if (!png && (header[0] !== 255 || header[1] !== 216 || header[2] !== 255))
    throw Error('Choose a JPEG or PNG file.')
  const [{ convert, explainConvert }, { IncrementalSha256 }] = await Promise.all([
    import('../../../src/convert/index.ts'),
    import('../../../src/source-identity.ts'),
  ])
  const recipe = png
    ? ({ format: 'png', width } as const)
    : ({
        format: 'jpeg',
        width,
        quality: 80,
        ...(fixed && { ...fixed, fit: 'fill' as const }),
      } as const)
  const format = recipe.format.toUpperCase()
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
    if (!collect || !drain) throw Error('No image memory plan is available.')
    const source = plan.reads.region
    send({
      type: 'plans',
      collect,
      drain,
      format,
      recipe: JSON.stringify(recipe)
        .replace(/"([a-zA-Z]+)":/g, '$1: ')
        .replaceAll(',', ', '),
      source: `${source.width} × ${source.height} ${format} · ${file.size.toLocaleString('en-US')} bytes`,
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
    const preview = new Blob([Uint8Array.from(result.bytes)], { type: `image/${recipe.format}` })
    send({
      type: 'done',
      dimensions: `${result.width} × ${result.height}`,
      digest: hash.digest(),
      bytes: result.bytes.length,
      preview,
    })
  }
}
