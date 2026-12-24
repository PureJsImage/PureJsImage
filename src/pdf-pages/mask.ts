import { spaceOf } from '../readers/pdf/colors.ts'
import type { File } from '../readers/pdf/file.ts'
import { tintFunction } from '../readers/pdf/functions.ts'
import { bad, type Dict, name } from '../readers/pdf/syntax.ts'
import { colorConverter } from './state.ts'

export async function maskOptions(file: File, d: Dict, g: Dict, res: Dict) {
  let background: number | undefined, transfer: Uint8Array | undefined
  const kind = name(file.get(d.get('S')))
  if (kind === 'Luminosity') {
    const spec = await spaceOf(file, new Map([['ColorSpace', file.get(g.get('CS'))]]), res)
    const bc = d.has('BC')
      ? file.nums(d.get('BC'), spec.channels)
      : spec.channels === 4
        ? [0, 0, 0, 1]
        : Array<number>(spec.channels).fill(0)
    background = colorConverter(spec)(Float64Array.from(bc))
  } else if (kind !== 'Alpha') bad()
  const tr = file.get(d.get('TR'))
  if (tr && name(tr) !== 'Identity') {
    const fn = await tintFunction(file, tr, 1, 1)
    transfer = new Uint8Array(256)
    const input = new Float64Array(1),
      out = new Float64Array(1)
    for (let i = 0; i < 256; i++) {
      input[0] = i / 255
      fn(input, out)
      transfer[i] = Math.round(Math.min(1, Math.max(0, Number(out[0]))) * 255)
    }
  }
  return { background, transfer }
}
