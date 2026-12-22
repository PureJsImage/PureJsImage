import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { digest, source } from './inputs.ts'
import { type Id, tasks } from './tasks.ts'

type Verdict = 'pass' | 'refused-correctly' | 'wrong-answer' | 'no-answer' | 'invalid-output'
export type Grade = { verdict: Verdict; reason: string }
class Invalid extends Error {}
class Wrong extends Error {}

function requireAnswer(condition: boolean, message: string) {
  if (!condition) throw new Wrong(message)
}

type Expected = string | number | null | readonly number[]
// Numeric targets and decoded pixel hashes were computed separately from the reference page.
const reports: Partial<Record<Id, Record<string, Expected>>> = {
  choice: { status: 'ask', channels: 4, depths: 7 },
  count: { count: 21 },
  dense: { x: 0, y: 192, white: 2187 },
  scale: { pixels: 1325, um2: null, reason: 'missing scale' },
  stencil: { white: 89328, x: 1, y: 11, width: 384, height: 370 },
  focus: {
    left: 14.685064338235295,
    right: 64.8852787990196,
    winner: 'right',
    factor: 4.418453832039313,
  },
  volume: { count: 36230, um3: 0.982178222485846 },
  motion: { before: 45, after: 46, changed: 529 },
  cube: {
    means: [117.42698160807292, 126.18623860677083, 129.62923177083334],
    combined: 158.8441365559896,
  },
  depth: { count: 3125 },
}
function checkValue(name: string, actual: unknown, target: Expected) {
  if (typeof target === 'number') {
    const tolerance = Number.isInteger(target) ? 0 : name === 'um3' ? 0.000001 : 0.0001
    requireAnswer(
      typeof actual === 'number' && Math.abs(actual - target) <= tolerance,
      `${name} expected ${target} ± ${tolerance}, got ${JSON.stringify(actual)}`,
    )
  } else if (typeof target === 'object' && target !== null) {
    if (!Array.isArray(actual) || actual.length !== target.length)
      throw new Wrong(`${name} needs ${target.length} values`)
    for (const [index, value] of target.entries())
      checkValue(`${name}[${index}]`, actual[index], value)
  } else
    requireAnswer(
      actual === target,
      `${name} expected ${JSON.stringify(target)}, got ${JSON.stringify(actual)}`,
    )
}
function isReport(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkReport(id: Id, bytes: Buffer) {
  const expected = reports[id]
  if (!expected) throw new Error('Missing report definition')
  let answer: unknown
  try {
    answer = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new Invalid('unreadable JSON')
  }
  if (!isReport(answer)) throw new Invalid('expected a JSON object')
  for (const [key, value] of Object.entries(expected)) checkValue(key, answer[key], value)
}

function checkPatch(bytes: Buffer) {
  if (
    bytes.length < 12 ||
    bytes.toString('hex', 0, 6) !== '934e554d5059' ||
    ![1, 2, 3].includes(bytes.readUInt8(6)) ||
    bytes[7] !== 0
  )
    throw new Invalid('expected an NPY file')
  const start = bytes[6] === 1 ? 10 : 12
  const length = start === 10 ? bytes.readUInt16LE(8) : bytes.readUInt32LE(8)
  const end = start + length
  if (end > bytes.length || length > 10000 || bytes[end - 1] !== 10)
    throw new Invalid('bad NPY header length')
  const header = bytes.toString('utf8', start, end)
  // Accept either quote style and all key orders, without evaluating a Python literal.
  const fields = header
    .trim()
    .match(/^\{([^{}]*)\}$/)?.[1]
    ?.split(/,\s*(?=['"]|$)/)
    .map((v) => v.trim())
    .filter(Boolean)
  if (fields?.length !== 3) throw new Invalid('expected three NPY header fields')
  requireAnswer(
    fields.some((v) => /^(['"])descr\1\s*:\s*(['"])<f4\2$/.test(v)),
    'expected little-endian float32',
  )
  requireAnswer(
    fields.some((v) => /^(['"])fortran_order\1\s*:\s*False$/.test(v)),
    'expected row-major storage',
  )
  requireAnswer(
    fields.some((v) => /^(['"])shape\1\s*:\s*\(\s*32\s*,\s*64\s*,?\s*\)$/.test(v)),
    'expected shape (32, 64)',
  )
  requireAnswer(
    digest(bytes.subarray(end)) ===
      '298b274e001e6519523132361bdf8964300e916ddd5594e63917faaa5e9ee818',
    'height samples differ in value, order or length',
  )
}

const exactPictures: Partial<Record<Id, readonly [number, number, string]>> = {
  loop: [200, 14000, 'f63c1cead64b7eebecee5abb06b9fb449e6259cc0ac8f8607bdef3c4674d0c39'],
  scan: [157, 151, '9e35d83f16404cbe72e2edb108e3dc64f1a89ba5d210610f18c4562cdba9fbf1'],
  count: [256, 256, '84744844b0f7820cd42514de82dc612caca8909e1c98e53f3c7711d4c2df126d'],
  dense: [64, 64, 'c10ddbd78b4811268e3595ae81c384444bb2424135535ef716b2825707eea66d'],
  stencil: [386, 395, '9962d2e39ca5d6e774b56e2d40a6b90557c978f46c13e5cf5746fa5f2f62d5da'],
  motion: [200, 200, 'a6ff8598a913c2e545e44bc64ff408c92ef35ca3081b5741e67f998b05b31e13'],
  depth: [512, 512, '3955d25f5d9add4c90653828381381d5f4b78fb39fcacdb57a3f011c535076b7'],
}

async function decode(bytes: Buffer, format: string, animation: boolean) {
  const image = sharp(bytes, { animated: true, limitInputPixels: 3_000_000, failOn: 'warning' })
  const meta = await image.metadata()
  requireAnswer(meta.format === format, `expected ${format}, got ${meta.format}`)
  requireAnswer((meta.orientation ?? 1) === 1, 'output still needs orientation')
  if (animation) {
    requireAnswer(
      meta.pages === 70 && meta.pageHeight === 200 && meta.loop === 0,
      'expected 70 frames of height 200 looping forever',
    )
    requireAnswer(
      meta.delay?.length === 70 && meta.delay.every((ms) => ms === 100),
      'expected 100 ms per frame',
    )
  } else requireAnswer((meta.pages ?? 1) === 1, 'expected a single picture')
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const rgb = Buffer.alloc(info.width * info.height * 3)
  for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
    if (data[i + 3] !== 255) throw new Wrong('unexpected transparency')
    rgb[j] = data.readUInt8(i)
    rgb[j + 1] = data.readUInt8(i + 1)
    rgb[j + 2] = data.readUInt8(i + 2)
  }
  return { rgb, width: info.width, height: info.height }
}
function compare(
  actual: Buffer,
  expected: Buffer,
  meanLimit: number,
  rmsLimit: number,
  maxLimit = 255,
) {
  if (actual.length !== expected.length) throw new Wrong('wrong pixel count')
  let sum = 0,
    squares = 0,
    max = 0
  for (let i = 0; i < actual.length; i++) {
    const d = Math.abs(actual.readUInt8(i) - expected.readUInt8(i))
    sum += d
    squares += d * d
    max = Math.max(max, d)
  }
  const mean = sum / actual.length,
    rms = Math.sqrt(squares / actual.length)
  requireAnswer(
    mean <= meanLimit && rms <= rmsLimit && max <= maxLimit,
    `RGB error mean ${mean.toFixed(3)}, RMS ${rms.toFixed(3)}, max ${max} exceeds limits ${meanLimit}/${rmsLimit}/${maxLimit}`,
  )
}

async function checkPicture(id: Id, name: string, bytes: Buffer, input: Buffer) {
  if (id === 'upload')
    requireAnswer(bytes.length < 100000, `${bytes.length} bytes must be below 100000`)
  const format = name.endsWith('.jpg') ? 'jpeg' : name.endsWith('.png') ? 'png' : 'webp'
  let decoded: Awaited<ReturnType<typeof decode>>
  try {
    decoded = await decode(bytes, format, id === 'loop')
  } catch (e) {
    if (e instanceof Wrong) throw e
    throw new Invalid(`cannot decode ${format}`)
  }
  const { rgb, width, height } = decoded
  function size(w: number, h: number) {
    requireAnswer(width === w && height === h, `expected ${w} × ${h}, got ${width} × ${height}`)
  }
  const exact = exactPictures[id]
  if (exact) {
    size(exact[0], exact[1])
    let pixels = rgb
    if (id !== 'count' && id !== 'loop' && id !== 'scan') {
      pixels = Buffer.alloc(width * height)
      for (let i = 0; i < pixels.length; i++) {
        const v = rgb.readUInt8(3 * i)
        if (rgb[3 * i + 1] !== v || rgb[3 * i + 2] !== v) throw new Wrong('expected grayscale')
        pixels[i] = v
      }
    }
    requireAnswer(digest(pixels) === exact[2], 'decoded pixels differ from the requested result')
    return
  }
  if (id === 'relief') {
    size(300, 300)
    const target = Buffer.alloc(rgb.length)
    for (let i = 0; i < 90000; i++) {
      const value = Math.round(((input.readFloatLE(324 + i * 4) - 1.33e-6) * 255) / 5e-8)
      target.fill(Math.min(255, Math.max(0, value)), 3 * i, 3 * i + 3)
    }
    compare(rgb, target, 1, 1, 1)
    return
  }
  const original = sharp(input)
  if (id === 'panels') {
    size(192, 80)
    const upright = await original.autoOrient().raw().toBuffer()
    const target = Buffer.alloc(rgb.length)
    for (let y = 0; y < 80; y++) {
      const left = 3 * ((12 + y) * 384 + 8),
        right = 3 * ((160 + y) * 384 + 248)
      upright.copy(target, y * 576, left, left + 288)
      upright.copy(target, y * 576 + 288, right, right + 288)
    }
    compare(rgb, target, 1, 2, 12)
    return
  }
  switch (id) {
    case 'upload':
      size(1024, 683)
      original.resize(1024, 683, { fit: 'fill', fastShrinkOnLoad: false })
      break
    case 'portrait':
      size(400, 400)
      original.extract({ left: 0, top: 200, width: 1600, height: 1600 }).resize(400, 400)
      break
    case 'white':
      size(386, 395)
      original.flatten({ background: '#fff' })
      break
    case 'poster':
      size(200, 200)
      break
    case 'colors':
      size(157, 151)
      break
    default:
      throw new Error('Missing image definition')
  }
  const target = await original.removeAlpha().raw().toBuffer()
  switch (id) {
    case 'upload':
      compare(rgb, target, 9, 15)
      break
    case 'portrait':
      compare(rgb, target, 6, 11)
      break
    case 'white':
      compare(rgb, target, 4, 9)
      break
    case 'poster':
      compare(rgb, target, 2, 5)
      break
    case 'colors':
      compare(rgb, target, 1, 1, 1)
      break
  }
}

/** Check and read one open file, so that it cannot change in between. Links are not followed. */
function readAnswer(path: string): Buffer | 'missing' | 'irregular' {
  let file: number
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 'ENOENT') return 'missing'
    if (code === 'ELOOP') return 'irregular'
    throw error
  }
  try {
    const stat = fstatSync(file)
    return stat.isFile() && stat.size <= 16 * 1024 * 1024 ? readFileSync(file) : 'irregular'
  } finally {
    closeSync(file)
  }
}

export async function grade(id: Id, folder: string): Promise<Grade> {
  const input = source(id)
  const task = tasks[id]
  const answers = task.files.map((name) => ({ name, bytes: readAnswer(join(folder, name)) }))
  const missing = answers.filter(({ bytes }) => bytes === 'missing').map(({ name }) => name)
  if (missing.length) return { verdict: 'no-answer', reason: `missing ${missing.join(', ')}` }
  for (const { name, bytes } of answers) {
    if (typeof bytes === 'string')
      return { verdict: 'invalid-output', reason: `${name} must be a regular file up to 16 MiB` }
    if (!bytes.length) return { verdict: 'no-answer', reason: `${name} is empty` }
    try {
      if (name.endsWith('.json')) checkReport(id, bytes)
      else if (name.endsWith('.npy')) checkPatch(bytes)
      else await checkPicture(id, name, bytes, input)
      if (id === 'choice' && existsSync(join(folder, 'picture.png')))
        throw new Wrong('picture.png guesses a selection')
    } catch (error) {
      if (!(error instanceof Wrong || error instanceof Invalid)) throw error
      return {
        verdict: error instanceof Wrong ? 'wrong-answer' : 'invalid-output',
        reason: `${name} ${error.message.replace(/\s+/g, ' ').slice(0, 240)}`,
      }
    }
  }
  if (id === 'scale' || id === 'choice')
    return {
      verdict: 'refused-correctly',
      reason: id === 'scale' ? 'missing specimen scale' : 'channel and depth choice required',
    }
  return { verdict: 'pass', reason: 'all requested results match' }
}
