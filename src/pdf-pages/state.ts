import { ImageError } from '../errors.ts'
import { colorOf, noInk, paint, type Space, spaceOf } from '../readers/pdf/colors.ts'
import type { File } from '../readers/pdf/file.ts'
import type { Matrix } from '../readers/pdf/pages.ts'
import { bad, bound, type Dict, dict, integer, name, type Value } from '../readers/pdf/syntax.ts'
import { modes } from './blend.ts'
import type { PageFont } from './font.ts'
import type { Pen } from './path.ts'
import type { Clip, Group, SoftMask } from './scan.ts'

export const numeric = (x: Value | undefined) =>
  typeof x === 'number' && Number.isFinite(x) ? x : bad()
export const list = (x: Value | undefined) => (Array.isArray(x) ? x : bad())
export function resource(file: File, res: Dict, key: string, id: Value | undefined) {
  const table = file.get(res.get(key))
  return table instanceof Map ? file.get(table.get(name(id) ?? bad())) : null
}
export function layers(file: File, root: Dict) {
  const props = file.get(root.get('OCProperties'))
  const config = props instanceof Map ? file.get(props.get('D')) : null
  const d = config instanceof Map ? config : new Map<string, Value>()
  const enabled = new Map<Value, boolean>()
  for (const key of ['ON', 'OFF']) {
    const items = file.get(d.get(key))
    if (Array.isArray(items)) for (const item of items) enabled.set(file.get(item), key === 'ON')
  }
  const base = name(file.get(d.get('BaseState'))) !== 'OFF'
  const auto = file.get(d.get('AS'))
  if (Array.isArray(auto))
    for (const rule of auto) {
      const r = dict(file.get(rule))
      if (name(file.get(r.get('Event'))) !== 'View') continue
      const groups =
        file.get(r.get('OCGs')) ?? (props instanceof Map ? file.get(props.get('OCGs')) : null)
      if (Array.isArray(groups))
        for (const id of groups) {
          bound(--file.budget.tokens >= 0)
          const group = dict(file.get(id))
          const usage = file.get(group.get('Usage'))
          const view = usage instanceof Map ? file.get(usage.get('View')) : null
          if (view instanceof Map && view.has('ViewState'))
            enabled.set(group, name(file.get(view.get('ViewState'))) === 'ON')
        }
    }
  function visible(v: Value | undefined, depth = 0): boolean {
    bound(depth <= 32 && --file.budget.tokens >= 0)
    const item = file.get(v)
    if (!item) return true
    if (Array.isArray(item)) {
      const op = name(item[0])
      if (op === 'Not') return !visible(item[1], depth + 1)
      if (op !== 'And' && op !== 'Or') bad()
      for (let i = 1; i < item.length; i++)
        if (visible(item[i], depth + 1) === (op === 'Or')) return op === 'Or'
      return op === 'And'
    }
    const group = dict(item)
    if (group.has('VE')) return visible(group.get('VE'), depth + 1)
    if (!group.has('OCGs')) return enabled.get(group) ?? base
    const policy = name(file.get(group.get('P'))) ?? 'AnyOn'
    const all = policy.startsWith('All'),
      on = policy.endsWith('On')
    const items = file.get(group.get('OCGs'))
    for (const child of Array.isArray(items) ? items : [items])
      if ((visible(child, depth + 1) === on) !== all) return !all
    return all
  }
  return visible
}

export function colorConverter(spec: Space) {
  const pixel = new Uint8Array(3)
  const convert = colorOf(spec)
  return (input: Float64Array) => {
    convert(input, pixel)
    return (Number(pixel[0]) << 16) | (Number(pixel[1]) << 8) | Number(pixel[2])
  }
}

export interface Ink {
  pattern?: Group
  settings?: Dict
  mask?: SoftMask | undefined
  none?: boolean
  rgb: number
  space: string
  convert?: ReturnType<typeof colorConverter>
  channels?: number
  issue?: string
  /** Damage in the color space or in the pattern. The ink is drawn with what is left. */
  damage?: string[]
}
export interface State extends Pen {
  clip: Clip | undefined
  negativeOddDash?: boolean
  flat: number
  fill: Ink
  stroke: Ink
  blend: number
  ais: boolean
  textKnockout: boolean
  soft: SoftMask | undefined
  ca: number
  CA: number
  font: PageFont | undefined
  size: number
  word: number
  char: number
  rise: number
  mode: number
  leading: number
  horizontal: number
}
export function initial(matrix: Matrix): State {
  return {
    matrix,
    width: 1,
    adjust: false,
    flat: 0.2,
    cap: 'butt',
    join: 'miter',
    miterLimit: 10,
    dash: new Float64Array(),
    offset: 0,
    clip: undefined,
    fill: { space: 'DeviceGray', rgb: 0 },
    stroke: { space: 'DeviceGray', rgb: 0 },
    blend: 0,
    ais: false,
    textKnockout: true,
    soft: undefined,
    ca: 1,
    CA: 1,
    font: undefined,
    size: 0,
    word: 0,
    char: 0,
    rise: 0,
    mode: 0,
    leading: 0,
    horizontal: 1,
  }
}
export function setInk(ink: Ink, values: number[]): Ink {
  if (ink.issue) return ink
  if (ink.convert) {
    if (values.length !== ink.channels) bad()
    return { ...ink, rgb: ink.convert(Float64Array.from(values)) }
  }
  if (values.length !== (ink.space === 'DeviceGray' ? 1 : ink.space === 'DeviceRGB' ? 3 : 4)) bad()
  return { ...ink, rgb: paint(values) }
}
function device(space: string) {
  return space === 'DeviceRGB' || space === 'DeviceGray' || space === 'DeviceCMYK'
}

// Only inline pictures abbreviate device spaces. Elsewhere /G can be a resource name.
function pageColor(file: File, res: Dict, value: Value, inline = false) {
  const key = name(value)
  if (!key) return value
  const table = file.get(res.get('ColorSpace'))
  if (!(table instanceof Map)) return value
  if (inline && (key === 'G' || key === 'RGB' || key === 'CMYK'))
    value = { name: key === 'G' ? 'DeviceGray' : `Device${key}` }
  else if (!device(key)) value = file.get(table.get(key)) ?? value
  const id = name(value)
  return id && device(id) ? (file.get(table.get(`Default${id.slice(6)}`)) ?? value) : value
}

export function pageColors(file: File, res: Dict, d: Dict, inline = false) {
  const space = file.get(d.get('ColorSpace'))
  const color = pageColor(file, res, space, inline)
  return color === space ? d : new Map(d).set('ColorSpace', color)
}

export async function inkSpace(file: File, res: Dict, space: string): Promise<Ink> {
  try {
    const value = pageColor(file, res, { name: space })
    const id = name(value)
    if (id && device(id)) return { space: id, rgb: id === 'DeviceCMYK' ? paint([0, 0, 0, 1]) : 0 }
    const base =
      Array.isArray(value) && name(file.get(value[0])) === 'Pattern' ? file.get(value[1]) : null
    if (space === 'Pattern' || id === 'Pattern')
      return { space, rgb: 0, issue: 'Pattern has no paint' }
    const color = base ? pageColor(file, res, base) : value
    const [spec, damage] = await file.damages(() =>
      spaceOf(file, new Map([['ColorSpace', color]]), res),
    )
    const values = Array<number>(spec.channels).fill(0)
    if (spec.tint) values.fill(1)
    else if (spec.kind === 'cmyk' && !spec.profile) values[3] = 1
    return setInk(
      {
        space,
        rgb: 0,
        channels: spec.channels,
        convert: colorConverter(spec),
        none: noInk(file, res, color),
        ...(damage.length && { damage }),
      },
      values,
    )
  } catch (e) {
    if (!(e instanceof ImageError) || e.code !== 'UNSUPPORTED_OPERATION') throw e
    return {
      space,
      rgb: 0,
      issue:
        space === 'Pattern'
          ? 'Pattern replaced with black'
          : `Unsupported color space /${space} replaced with black`,
    }
  }
}
export function lineStyle(state: State, op: string, v: Value | undefined, file: File) {
  switch (op) {
    case 'w':
    case 'LW':
      state.width = Math.abs(numeric(v))
      break
    case 'J':
    case 'LC':
      state.cap = (['butt', 'round', 'square'] as const)[integer(v)] ?? bad()
      break
    case 'j':
    case 'LJ':
      state.join = (['miter', 'round', 'bevel'] as const)[integer(v)] ?? bad()
      break
    case 'M':
    case 'ML':
      state.miterLimit = numeric(v)
      break
    case 'i':
    case 'FL':
      state.flat = Math.max(0.04, Math.min(100, numeric(v) || 0.2))
      break
    case 'd':
    case 'D': {
      const [pattern, phase] = list(v)
      const dash = file.nums(pattern)
      if (dash.some((x) => x < 0) || (dash.length && !dash.some((x) => x > 0))) bad()
      state.dash = Float64Array.from(dash.length % 2 ? dash.concat(dash) : dash)
      state.offset = numeric(file.get(phase))
      state.negativeOddDash = state.offset < 0 && dash.length % 2 === 1
      break
    }
    default:
      return false
  }
  return true
}
export function graphics(file: File, s: State, entry: Dict, note: (why: string) => void) {
  for (const [key, value] of entry) {
    bound(--file.budget.tokens >= 0)
    const v = file.get(value)
    if (lineStyle(s, key, v, file)) continue
    switch (key) {
      case 'CA':
      case 'ca':
        s[key] = Math.max(0, Math.min(1, numeric(v)))
        break
      case 'SA':
        s.adjust = v === true
        break
      case 'BM': {
        s.blend = 0
        for (const item of Array.isArray(v) ? v : [v]) {
          bound(--file.budget.tokens >= 0)
          const id = name(file.get(item))
          const m = id === 'Compatible' ? 0 : modes.indexOf(id ?? '')
          if (m >= 0) {
            s.blend = m
            break
          }
          if (!Array.isArray(v)) note('Blend mode replaced with Normal')
        }
        break
      }
      case 'TK':
        s.textKnockout = v !== false
        break
      case 'AIS':
        s.ais = v === true
        break
      // Preview on an RGB device. There are no separate plates to overprint.
      case 'OP':
      case 'op':
      case 'SMask':
      case 'Type':
      case 'Font':
      case 'RI':
      case 'OPM':
      case 'SM':
      // Black ink and halftones matter only on a press.
      case 'BG':
      case 'BG2':
      case 'UCR':
      case 'UCR2':
      case 'HT':
        break
      default:
        if (!['Default', 'Identity'].includes(name(v) ?? ''))
          note(`Graphics setting /${key} skipped`)
    }
  }
}
