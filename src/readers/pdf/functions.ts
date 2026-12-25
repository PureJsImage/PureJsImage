import { unsupportedOperation } from '../../errors.ts'
import { calculator } from './calculator.ts'
import type { File } from './file.ts'
import { bad, bound, type Dict, dict, integer, type Stream, stream, type Value } from './syntax.ts'

export type Tint = (input: Float64Array, out: Float64Array) => void
const clip = (x: number, a: number, b: number) => Math.max(a, Math.min(x, b))
const interpolate = (x: number, a: number, b: number) => a + x * (b - a)

function intervals(file: File, v: Value | undefined, n: number) {
  const pairs = file.nums(v, n * 2)
  for (let i = 0; i < n * 2; i += 2) if (Number(pairs[i]) > Number(pairs[i + 1])) bad()
  return pairs
}

// ISO 32000-1, 7.10.2. The first input varies fastest. Read the packed
// samples directly so that one bit per sample stays one bit in memory.
async function sampled(
  file: File,
  s: Stream,
  inputs: number,
  outputs: number,
  range: number[],
  room: { bytes: number },
): Promise<Tint> {
  const d = s.dict
  const bits = integer(file.get(d.get('BitsPerSample')))
  if (![1, 2, 4, 8, 12, 16, 24, 32].includes(bits)) bad()
  if ((file.get(d.get('Order')) ?? 1) !== 1)
    throw unsupportedOperation('Use a PDF program for cubic sampled tint functions.')
  const size = file.nums(d.get('Size'), inputs)
  const encode = d.has('Encode')
    ? file.nums(d.get('Encode'), inputs * 2)
    : size.flatMap((n) => [0, n - 1])
  const decode = d.has('Decode') ? file.nums(d.get('Decode'), outputs * 2) : range
  const stride = new Uint32Array(inputs)
  let count = outputs,
    dimensions = 0
  for (let i = 0; i < inputs; i++) {
    const n = integer(size[i], 1)
    stride[i] = count
    if (n > 1) dimensions++
    count *= n
    bound(count * bits <= room.bytes * 8 && dimensions <= 12)
  }
  const length = Math.ceil((count * bits) / 8)
  const bytes = await file.data(s, false, length, room.bytes)
  if (bytes.length < length) bad()
  room.bytes -= bytes.length
  const max = 2 ** bits - 1
  function read(index: number) {
    const bit = index * bits,
      p = bit >>> 3
    if (bits <= 8) return (Number(bytes[p]) >>> (8 - bits - (bit & 7))) & max
    const pair = Number(bytes[p]) * 256 + Number(bytes[p + 1])
    if (bits === 12) return (pair >>> (4 - (bit & 7))) & 4095
    if (bits === 16) return pair
    const triple = pair * 256 + Number(bytes[p + 2])
    return bits === 24 ? triple : triple * 256 + Number(bytes[p + 3])
  }
  if (inputs === 1 && count <= 65536) {
    // Most gradients have one input and a short table.
    const table = new Float64Array(count)
    for (let i = 0; i < count; i++) table[i] = read(i)
    const from = Number(encode[0]),
      to = Number(encode[1]),
      last = Number(size[0]) - 1
    return (x, out) => {
      const at = clip(interpolate(Number(x[0]), from, to), 0, last)
      const f = at - Math.floor(at),
        start = Math.floor(at) * outputs
      file.budget.charge((f ? 2 : 1) * (outputs + 1))
      for (let c = 0; c < outputs; c++) {
        const a = Number(table[start + c])
        const sum = f ? a * (1 - f) + Number(table[start + outputs + c]) * f : a
        out[c] = interpolate(sum / max, Number(decode[2 * c]), Number(decode[2 * c + 1]))
      }
    }
  }
  const offsets = new Uint32Array(1 << dimensions),
    weights = new Float64Array(offsets.length)
  return (x, out) => {
    let start = 0,
      n = 1
    weights[0] = 1
    for (let i = 0; i < inputs; i++) {
      const at = clip(
        interpolate(Number(x[i]), Number(encode[2 * i]), Number(encode[2 * i + 1])),
        0,
        Number(size[i]) - 1,
      )
      const f = at - Math.floor(at),
        step = Number(stride[i])
      start += Math.floor(at) * step
      if (!f) continue
      for (let j = 0; j < n; j++) {
        offsets[n + j] = Number(offsets[j]) + step
        weights[n + j] = Number(weights[j]) * f
        weights[j] = Number(weights[j]) * (1 - f)
      }
      n *= 2
    }
    file.budget.charge(n * (outputs + 1))
    for (let c = 0; c < outputs; c++) {
      let sum = 0
      for (let j = 0; j < n; j++) sum += Number(weights[j]) * read(start + Number(offsets[j]) + c)
      out[c] = interpolate(sum / max, Number(decode[2 * c]), Number(decode[2 * c + 1]))
    }
  }
}

function exponential(file: File, d: Dict, outputs: number): Tint {
  const power = file.get(d.get('N'))
  if (typeof power !== 'number') bad()
  const a = file.nums(d.get('C0') ?? [0], outputs),
    b = file.nums(d.get('C1') ?? [1], outputs)
  return (x, out) => {
    const t = power === 1 ? Number(x[0]) : Number(x[0]) ** power
    for (let i = 0; i < outputs; i++) out[i] = interpolate(t, Number(a[i]), Number(b[i]))
  }
}

export async function tintFunction(
  file: File,
  value: Value,
  inputs: number,
  outputs: number,
): Promise<Tint> {
  // Drawing programs write a smooth gradient as 255 parts.
  const room = { bytes: 8 << 20, nodes: 1200 }
  async function load(v: Value, channels: number, depth: number): Promise<Tint> {
    bound(depth <= 12 && --room.nodes >= 0)
    const s = stream(v)
    const d = s?.dict ?? dict(v)
    const type = integer(file.get(d.get('FunctionType')))
    const single = type === 2 || type === 3
    if (single ? inputs !== 1 : type !== 0 && type !== 4)
      throw unsupportedOperation(
        `Cannot use tint function type ${type} with ${inputs} inputs. Export the picture again.`,
      )
    const domain = intervals(file, d.get('Domain') ?? (type === 2 ? [0, 1] : undefined), inputs)
    if (type === 0) {
      for (let i = 0; i < inputs; i++) if (domain[2 * i] === domain[2 * i + 1]) bad()
    }
    const range = d.has('Range') ? intervals(file, d.get('Range'), channels) : undefined
    const x = new Float64Array(inputs)
    let evaluate: Tint
    if (type === 4) {
      if (!s || !range) bad()
      evaluate = calculator(await file.data(s, false, undefined, 65536), file.budget)
    } else if (type === 0) {
      if (!s || !range) bad()
      evaluate = await sampled(file, s, inputs, channels, range, room)
    } else if (type === 2) evaluate = exponential(file, d, channels)
    else {
      const parts = file.get(d.get('Functions'))
      if (!Array.isArray(parts) || !parts.length) bad()
      bound(parts.length <= 1024)
      const bounds = [
        Number(domain[0]),
        ...file.nums(d.get('Bounds'), parts.length - 1),
        Number(domain[1]),
      ]
      const encode = file.nums(d.get('Encode'), parts.length * 2)
      const children: Tint[] = []
      for (let i = 0; i < parts.length; i++) {
        if (Number(bounds[i]) >= Number(bounds[i + 1])) bad()
        children.push(await load(file.get(parts[i]), channels, depth + 1))
      }
      const arg = new Float64Array(1)
      evaluate = (x, out) => {
        const t = Number(x[0])
        let i = 0
        for (let end = children.length - 1; i < end; ) {
          const middle = (i + end + 1) >> 1
          if (t >= Number(bounds[middle])) i = middle
          else end = middle - 1
        }
        const lo = Number(bounds[i])
        arg[0] = interpolate(
          (t - lo) / (Number(bounds[i + 1]) - lo),
          Number(encode[2 * i]),
          Number(encode[2 * i + 1]),
        )
        const child = children[i] ?? bad()
        child(arg, out)
      }
    }
    return (input, out) => {
      file.budget.charge(inputs + channels)
      for (let i = 0; i < inputs; i++) {
        const a = Number(domain[2 * i]),
          b = Number(domain[2 * i + 1])
        const t = clip(Number(input[i]), a, b)
        x[i] = type === 0 ? (t - a) / (b - a) : t
      }
      evaluate(x, out)
      for (let i = 0; i < channels; i++) {
        const y = Number(out[i])
        if (!Number.isFinite(y)) bad()
        if (range) out[i] = clip(y, Number(range[2 * i]), Number(range[2 * i + 1]))
      }
    }
  }
  if (!Array.isArray(value)) return load(value, outputs, 1)
  if (value.length !== outputs) bad()
  const functions: Tint[] = []
  for (const item of value) functions.push(await load(file.get(item), 1, 1))
  const y = new Float64Array(1)
  return (input, out) => {
    for (let i = 0; i < outputs; i++) {
      const fn = functions[i] ?? bad()
      fn(input, y)
      out[i] = Number(y[0])
    }
  }
}
