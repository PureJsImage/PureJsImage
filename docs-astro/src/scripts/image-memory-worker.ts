import type { ManagedMemory } from '../../../src/convert/index.ts'
import { resizeAdvice } from '../utils/image-memory-calculator.ts'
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
      code: string
      drainCode: string
      advice: string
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

function exampleCode(bytes: number, recipe: string, drain: boolean) {
  return `import { convert } from 'purejsimage/convert'

// file is a File or Blob
const recipe = ${recipe}
const options = {
  maxManagedBytes: ${bytes},
  limits: { maxPixels: 32000000, maxInputBytes: 33554432 }
}
${
  drain
    ? `let size = 0
const sink = {
  async write(chunk) { size += chunk.length },
  async close() {}, async abort() {}
}
await convert(file, recipe, { ...options, sink })`
    : `const { bytes } = await convert(file, recipe, options)`
}`
}

async function resize({ file, action, maxManagedBytes, width, fixed }: Resize) {
  const header = await file
    .slice(0, 8)
    .arrayBuffer()
    .then(
      (bytes) => new Uint8Array(bytes),
      () => undefined,
    )
  if (!header?.length) throw Error('Cannot read the file. Select it again or choose another file.')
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
    const text = JSON.stringify(recipe)
      .replace(/"([a-zA-Z]+)":/g, '$1: ')
      .replaceAll(',', ', ')
    send({
      type: 'plans',
      collect,
      drain,
      format,
      code: exampleCode(maxManagedBytes, text, false),
      drainCode: exampleCode(maxManagedBytes, text, true),
      advice: collect.status === 'unknown' ? resizeAdvice(collect.reason, source.width) : '',
      source: `${source.width} × ${source.height} ${format} · ${file.size.toLocaleString('en-US')} bytes · Planned output ${plan.width} × ${plan.height} px`,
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
