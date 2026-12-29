// Switch these on together with support in library.ts and the public package.
export const available = {
  metadata: false,
  describe: false,
  verify: false,
  explainConvertMany: false,
}
export const hosts = ['Browser', 'Node.js', 'Lambda', 'Worker'] as const
export type Host = (typeof hosts)[number]
export interface Settings {
  format: 'webp' | 'jpeg' | 'avif'
  quality: number
  limit: number
  metadata: 'none' | 'basic'
  heic: boolean
  frame?: number
  tall?: boolean
}
export const defaults: Settings = {
  format: 'webp',
  quality: 78,
  limit: 0,
  metadata: 'none',
  heic: false,
}
export const maxFile = 32 * 1024 ** 2
export function job(s: Settings) {
  const recipe = (width: number) => ({
    format: s.format,
    width,
    ...(s.tall ? { height: 960 } : {}),
    ...(s.quality === (s.format === 'avif' ? 72 : 80) ? {} : { quality: s.quality }),
    ...(s.frame === undefined ? {} : { frame: s.frame }),
    ...(available.metadata ? { metadata: s.metadata } : {}),
  })
  return {
    recipes: { small: recipe(128), medium: recipe(256), large: recipe(480) },
    options: {
      limits: { maxInputBytes: maxFile, maxPixels: 32000000, maxDecodedBytes: 160000000 },
      ...(available.describe ? { describe: true } : {}),
      ...(available.verify ? { verify: true } : {}),
      ...(s.limit ? { maxManagedBytes: s.limit * 1024 ** 2 } : {}),
    },
  }
}

export function exampleCode(s: Settings, host: Host) {
  const { recipes, options } = job(s)
  const single = s.limit && !available.explainConvertMany
  const run = single ? 'convert' : 'convertMany'
  const literal = (obj: object, indent?: number) =>
    JSON.stringify(obj, null, indent)
      .replace(/"(\w+)":\s*/g, '$1: ')
      .replace(/"([a-z]+)"/g, "'$1'")
      .replace(/,(?=\w)/g, ', ')
  const setup = `import { ${run} } from 'purejsimage/convert'
${s.heic ? "import { experimentalHeicCodec } from 'purejsimage/codecs/experimental/heic'\n" : ''}
const recipes = {
${Object.entries(recipes)
  .map(([name, r]) => `  ${name}: ${literal(r)},`)
  .join('\n')}
}
async function copies(input) {
${
  single
    ? `  const files = {}
  for (const [key, recipe] of Object.entries(recipes)) {
    files[key] = await convert(input, recipe, options)
  }
  return files`
    : '  return convertMany(input, recipes, options)'
}
}
const options = ${literal(options, 2)}
${s.heic ? 'options.codecs = [experimentalHeicCodec]\n' : ''}
`
  if (host === 'Node.js')
    return `// npm install purejsimage
// node resize.mjs photo.jpg
${setup}
import { writeFile } from 'node:fs/promises'
const files = await copies(process.argv[2])
for (const [key, file] of Object.entries(files)) {
  await writeFile(key + '.${s.format}', file.bytes)
  console.log(key, file.width, file.height, file.changes)
}`
  if (host === 'Lambda')
    return `// Node.js module. Pass { image: base64 } for a small file.
${setup}
export async function handler({ image }) {
  if (typeof image !== 'string' || image.length > 4000000) {
    throw Error('Send up to 4 MB of base64')
  }
  const files = await copies(Buffer.from(image, 'base64'))
  const result = {}
  let total = 0
  for (const [key, file] of Object.entries(files)) {
    total += file.bytes.length
    if (total > 4000000) throw Error('Response too large')
    result[key] = { type: file.mimeType,
      image: Buffer.from(file.bytes).toString('base64') }
  }
  return result
}`
  if (host === 'Worker')
    return `// POST one picture. Read the reply with response.formData().
${setup}
export default {
  async fetch(request) {
    if (request.method !== 'POST' || !request.body) {
      return new Response('POST a picture', { status: 400 })
    }
    const reader = request.body.getReader()
    const parts = []
    let size = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > options.limits.maxInputBytes) {
        await reader.cancel()
        return new Response('Too large', { status: 413 })
      }
      parts.push(value)
    }
    try {
      const files = await copies(new Blob(parts))
      const data = new FormData()
      for (const [key, file] of Object.entries(files)) {
        data.set(key, new Blob([file.bytes], { type: file.mimeType }), key + '.${s.format}')
      }
      return new Response(data)
    } catch {
      return new Response('Cannot convert this file', { status: 422 })
    }
  }
}`
  return `// Use a browser bundler. Add <input type="file"> and <output></output>.
${setup}
const picker = document.querySelector('input[type=file]')
const output = document.querySelector('output')
const urls = []
picker.onchange = async () => {
  const input = picker.files[0]
  if (!input) return
  picker.disabled = true
  output.replaceChildren()
  for (const url of urls.splice(0)) URL.revokeObjectURL(url)
  try {
    const files = await copies(input)
    for (const [key, file] of Object.entries(files)) {
      const link = document.createElement('a')
      link.download = key + '.${s.format}'
      link.textContent = 'Download ' + link.download
      link.href = URL.createObjectURL(new Blob([file.bytes], { type: file.mimeType }))
      urls.push(link.href)
      output.append(link, ' ')
    }
  } catch (error) {
    output.textContent = String(error)
  } finally {
    picker.disabled = false
  }
}`
}
