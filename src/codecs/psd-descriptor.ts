import { type ImageSource, readExactly } from '../source.ts'
import { ascii, int32, type Span, uint16, uint32, unicodeString } from './psd-file.ts'

/** The settings of a text or an effect: names with values, which can hold more settings. */
export type Settings = Map<string, SettingsValue>
export type SettingsValue = number | string | boolean | Settings | SettingsValue[] | undefined

const maximumBytes = 1_048_576
const maximumDepth = 16
const maximumItems = 20_000

class Cut extends Error {}

/** What was read before a cut or an unknown type stays in the result. */
class SettingsReader {
  readonly #data: Uint8Array
  readonly #view: DataView
  #at: number
  #items = 0

  constructor(data: Uint8Array, at: number) {
    this.#data = data
    this.#view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    this.#at = at
  }

  #skip(length: number): number {
    const start = this.#at
    if (start + length > this.#data.length) throw new Cut()
    this.#at = start + length
    return start
  }

  #uint32 = () => uint32(this.#data, this.#skip(4))

  #float64 = () => this.#view.getFloat64(this.#skip(8))

  #key(): string {
    // A length of 0 stands for a key of four letters.
    const length = this.#uint32() || 4
    if (length > 256) throw new Cut()
    return ascii(this.#data, this.#skip(length), length)
  }

  #text(): string {
    const start = this.#at
    const length = this.#uint32()
    this.#skip(2 * length)
    return unicodeString(this.#data, start)
  }

  settings(into: Settings, depth = 0): Settings {
    if (depth > maximumDepth) throw new Cut()
    this.#text()
    this.#key()
    const count = this.#uint32()
    for (let i = 0; i < count; i++) {
      const key = this.#key()
      const type = ascii(this.#data, this.#skip(4), 4)
      // Add what holds more first, so that a cut keeps the part that was read.
      this.#value(type, depth + 1, (value) => into.set(key, value))
    }
    return into
  }

  #value(type: string, depth: number, keep: (value: SettingsValue) => void): void {
    if (depth > maximumDepth || ++this.#items > maximumItems) throw new Cut()
    if (type === 'Objc' || type === 'GlbO') {
      const inner: Settings = new Map()
      keep(inner)
      this.settings(inner, depth)
    } else if (type === 'VlLs') {
      const list: SettingsValue[] = []
      keep(list)
      const count = this.#uint32()
      for (let i = 0; i < count; i++)
        this.#value(ascii(this.#data, this.#skip(4), 4), depth + 1, (value) => list.push(value))
    } else if (type === 'doub') keep(this.#float64())
    else if (type === 'UntF') {
      this.#skip(4)
      keep(this.#float64())
    } else if (type === 'TEXT') keep(this.#text())
    else if (type === 'enum') {
      this.#key()
      keep(this.#key())
    } else if (type === 'long') keep(int32(this.#data, this.#skip(4)))
    else if (type === 'comp') this.#skip(8)
    else if (type === 'bool') keep(this.#data[this.#skip(1)] !== 0)
    else if (type === 'alis' || type === 'tdta') this.#skip(this.#uint32())
    else if (type === 'type' || type === 'GlbC') {
      this.#text()
      this.#key()
    } else throw new Cut()
  }
}

function readSettings(data: Uint8Array, at: number): Settings {
  const settings: Settings = new Map()
  try {
    new SettingsReader(data, at).settings(settings)
  } catch (error) {
    if (!(error instanceof Cut)) throw error
  }
  return settings
}

const start = (source: ImageSource, { offset, length }: Span) =>
  readExactly(source, offset, Math.min(length, maximumBytes))

/** The words of a text layer. The font settings after them are not read. */
export async function layerText(source: ImageSource, block: Span): Promise<string | undefined> {
  const data = await start(source, block)
  // Version, six numbers of the placement, text version, settings version.
  const text = readSettings(data, 2 + 48 + 2 + 4).get('Txt ')
  return typeof text === 'string' ? text : undefined
}

const effectNames: Readonly<Record<string, string>> = {
  DrSh: 'drop-shadow',
  IrSh: 'inner-shadow',
  OrGl: 'outer-glow',
  IrGl: 'inner-glow',
  ebbl: 'bevel-emboss',
  ChFX: 'satin',
  SoFi: 'color-overlay',
  GrFl: 'gradient-overlay',
  patternFill: 'pattern-overlay',
  FrFX: 'stroke',
  dropShadowMulti: 'drop-shadow',
  innerShadowMulti: 'inner-shadow',
  solidFillMulti: 'color-overlay',
  gradientFillMulti: 'gradient-overlay',
  frameFXMulti: 'stroke',
}

const isOn = (value: SettingsValue): boolean =>
  value instanceof Map ? value.get('enab') === true : Array.isArray(value) && value.some(isOn)

/** Effects of files from Photoshop 5, each with the place of its switch. */
const oldEffects: Readonly<Record<string, readonly [name: string, enabled: number]>> = {
  dsdw: ['drop-shadow', 38],
  isdw: ['inner-shadow', 38],
  oglw: ['outer-glow', 30],
  iglw: ['inner-glow', 30],
  bevl: ['bevel-emboss', 55],
  sofi: ['color-overlay', 23],
}

function oldLayerEffects(data: Uint8Array): readonly string[] {
  const names: string[] = []
  let at = 4
  for (let left = uint16(data, 2); left > 0 && at + 12 <= data.length; left--) {
    const key = ascii(data, at + 4, 4)
    const known = Object.hasOwn(oldEffects, key) ? oldEffects[key] : undefined
    at += 12
    // The first entry switches all of them.
    if (key === 'cmnS' && data[at + 4] === 0) return []
    if (known && data[at + known[1]] === 1) names.push(known[0])
    at += uint32(data, at - 4)
  }
  return names
}

/** The effects that are switched on. */
export async function layerEffects(source: ImageSource, block: Span): Promise<readonly string[]> {
  const data = await start(source, block)
  if (data.length >= 8 && ascii(data, 4, 4) === '8BIM') return oldLayerEffects(data)
  const settings = readSettings(data, 8)
  if (settings.get('masterFXSwitch') === false) return []
  const names = new Set<string>()
  for (const [key, value] of settings) {
    const name = Object.hasOwn(effectNames, key) ? effectNames[key] : undefined
    if (name && isOn(value)) names.add(name)
  }
  return [...names]
}
