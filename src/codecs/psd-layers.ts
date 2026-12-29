import type { AbortOptions } from '../abort.ts'
import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { decoderFor } from '../host-globals.ts'
import { type ImageSource, SourceReader } from '../source.ts'
import {
  ascii,
  int16,
  int32,
  type PsdFile,
  readLength,
  type Span,
  uint16,
  uint32,
  unicodeString,
} from './psd-file.ts'

export type PsdLayerKind =
  | 'pixels'
  | 'group'
  | 'text'
  | 'shape'
  | 'fill'
  | 'adjustment'
  | 'smart-object'

export interface Rectangle {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export interface PsdChannel extends Span {
  offset: number
  /** 0 and up are colors. -1 is transparency, -2 the mask, -3 the drawn part of a double mask. */
  readonly id: number
}

export interface PsdMask {
  /** -2, or -3 for the drawn mask of a layer that also has a path. */
  readonly channel: -2 | -3
  readonly place: Rectangle
  /** The value outside of `place`, from 0 to 255. */
  readonly outside: number
  /** 255 when the mask works in full. */
  readonly density: number
  readonly feather: number
}

export interface PsdLayer extends Rectangle {
  /** The place in the list. 0 is the bottom of the stack. */
  index: number
  readonly name: string
  readonly kind: PsdLayerKind
  /** Set for an adjustment, such as "curves". */
  readonly adjustment?: string
  readonly channels: readonly PsdChannel[]
  /** Four letters, such as "norm". */
  readonly blend: string
  /** 0 to 255. */
  readonly opacity: number
  /** The opacity of the pixels without the effects, 0 to 255. */
  readonly fill: number
  readonly visible: boolean
  /** Drawn only where the layer below has pixels. */
  readonly clipped: boolean
  /**
   * The mask. With a drawn mask and a path, this is both of them multiplied, and `drawnMask` is the
   * drawn one alone.
   */
  readonly mask?: PsdMask
  readonly drawnMask?: PsdMask
  /** The layer has a mask that is switched off. */
  readonly maskOff: boolean
  /** Blocks that are read again for a layer that is listed. */
  readonly text?: Span
  readonly effects?: Span
  /** The group that holds this layer. */
  group?: PsdLayer
  /** False when a group around this layer is hidden. */
  shown: boolean
}

/** What the start of the layer section says, before any record is read. */
export interface PsdLayerStart {
  readonly count: number
  /** The first record. */
  readonly offset: number
  readonly end: number
  /** The first extra channel of the merged picture is its transparency. */
  readonly transparent: boolean
}

// Keys whose length field has 8 bytes in the large variant.
const wideKeys = new Set([
  ...['LMsk', 'Lr16', 'Lr32', 'Layr', 'Mt16', 'Mt32', 'Mtrn', 'Alph'],
  ...['FMsk', 'lnk2', 'FEid', 'FXid', 'PxSD'],
])

const isBlock = (data: Uint8Array, offset: number): boolean => {
  const mark = ascii(data, offset, 4)
  return mark === '8BIM' || mark === '8B64'
}

/**
 * Visit tagged blocks up to `end`. The programs that write them do not agree on the padding, so up
 * to 3 bytes between two blocks are skipped. Anything else ends the walk.
 */
async function eachBlock(
  reader: SourceReader,
  end: number,
  big: boolean,
  visit: (key: string, block: Span) => Promise<void> | void,
): Promise<void> {
  while (reader.position + 12 <= end) {
    const start = reader.position
    const head = Uint8Array.from(await reader.read(Math.min(12, end - start)))
    let gap = 0
    while (gap < 4 && !isBlock(head, gap)) gap++
    if (gap === 4 || start + gap + 12 > end) return
    reader.position = start + gap
    const mark = ascii(await reader.read(8), 0, 8)
    const key = mark.slice(4)
    const wide = big && (mark.startsWith('8B64') || wideKeys.has(key))
    if (reader.position + (wide ? 8 : 4) > end) return
    const length = await readLength(reader, wide)
    const offset = reader.position
    if (offset + length > end)
      throw invalidInput(
        `The layer data "${printable(key)}" of this PSD is longer than its section`,
      )
    await visit(key, { offset, length })
    reader.position = offset + length
  }
}

const printable = (key: string): string => key.replace(/[^\x20-\x7e]/gu, '?')

/** Find the layer records and learn how the merged picture stores transparency. */
export async function readLayerStart(source: ImageSource, file: PsdFile): Promise<PsdLayerStart> {
  const { offset, length } = file.layers
  const sectionEnd = offset + length
  const none = { count: 0, offset, end: offset, transparent: false }
  const lengthBytes = file.big ? 8 : 4
  if (length < lengthBytes) return none
  const reader = new SourceReader(source, offset, 64)
  const infoLength = await readLength(reader, file.big)
  const infoAt = reader.position
  const infoEnd = infoAt + infoLength
  if (infoEnd > sectionEnd)
    throw invalidInput('The layer list of this PSD is longer than its section')
  let start = none
  if (infoLength >= 2) {
    const count = int16(await reader.read(2), 0)
    start = { count: Math.abs(count), offset: infoAt + 2, end: infoEnd, transparent: count < 0 }
  }
  reader.position = infoEnd
  if (infoEnd + 4 > sectionEnd) return start
  // The length of the global mask, which programs without one leave out or set to 0.
  const maskLength = await readLength(reader, false)
  if (reader.position + maskLength > sectionEnd) return start
  reader.skip(maskLength)
  let { transparent } = start
  await eachBlock(reader, sectionEnd, file.big, async (key, block) => {
    if (key === 'Mtrn' || key === 'Mt16' || key === 'Mt32') transparent = true
    // Files with 16 or 32 bits for each sample keep their layers here.
    if ((key !== 'Lr16' && key !== 'Lr32' && key !== 'Layr') || start.count || block.length < 2)
      return
    const count = int16(await reader.read(2), 0)
    if (count < 0) transparent = true
    start = {
      count: Math.abs(count),
      offset: block.offset + 2,
      end: block.offset + block.length,
      transparent,
    }
  })
  return { ...start, transparent }
}

const adjustments: Readonly<Record<string, string>> = {
  levl: 'levels',
  curv: 'curves',
  brit: 'brightness-contrast',
  CgEd: 'brightness-contrast',
  blnc: 'color-balance',
  'hue ': 'hue-saturation',
  hue2: 'hue-saturation',
  selc: 'selective-color',
  mixr: 'channel-mixer',
  grdm: 'gradient-map',
  phfl: 'photo-filter',
  blwh: 'black-and-white',
  expA: 'exposure',
  vibA: 'vibrance',
  thrs: 'threshold',
  nvrt: 'invert',
  post: 'posterize',
  clrL: 'color-lookup',
}
const smartObjects = new Set(['SoLd', 'SoLE', 'PlLd', 'plLd'])
const fills = new Set(['SoCo', 'GdFl', 'PtFl'])
const maximumName = 512

const rectangle = (data: Uint8Array, offset: number): Rectangle => {
  const top = int32(data, offset)
  const left = int32(data, offset + 4)
  return {
    left,
    top,
    width: Math.max(0, int32(data, offset + 12) - left),
    height: Math.max(0, int32(data, offset + 8) - top),
  }
}

const float64 = (data: Uint8Array, offset: number): number =>
  new DataView(data.buffer, data.byteOffset + offset, 8).getFloat64(0)

interface Masks extends Pick<PsdLayer, 'mask' | 'drawnMask' | 'maskOff'> {
  /** The mask was made from the path of the layer. */
  readonly fromPath: boolean
}

/** The masks of a layer. The programs write the second rectangle before the settings. */
function parseMasks(data: Uint8Array): Masks {
  if (data.length < 18) return { maskOff: false, fromPath: false }
  const flags = data[17] ?? 0
  const both = data.length >= 36
  let at = both ? 36 : 18
  // The density and the soft edge of the drawn mask, then those of the path.
  const settings = [255, 0, 255, 0]
  if (flags & 16 && at < data.length) {
    const present = data[at++] ?? 0
    for (let bit = 0; bit < 4; bit++) {
      if (!(present & (1 << bit))) continue
      const size = bit % 2 ? 8 : 1
      if (at + size > data.length) break
      settings[bit] = size === 1 ? (data[at] ?? 255) : float64(data, at)
      at += size
    }
  }
  const [drawnDensity = 255, drawnFeather = 0, pathDensity = 255, pathFeather = 0] = settings
  const fromPath = (flags & 8) !== 0
  const drawnMask: PsdMask = {
    channel: -3,
    place: rectangle(data, 20),
    outside: data[19] ?? 0,
    density: drawnDensity,
    feather: drawnFeather,
  }
  const mask: PsdMask = {
    channel: -2,
    place: rectangle(data, 0),
    outside: data[16] ?? 0,
    density: fromPath ? pathDensity : drawnDensity,
    feather: fromPath ? pathFeather : drawnFeather,
  }
  if (flags & 2) return { maskOff: true, fromPath }
  // A drawn mask that is switched off leaves the path.
  const drawn = both && !((data[18] ?? 0) & 2)
  return { mask, ...(drawn ? { drawnMask } : {}), maskOff: false, fromPath }
}

/** Names of old files have no stated encoding. Most are ASCII, UTF-8 or Mac Roman. */
function oldName(data: Uint8Array): string {
  try {
    return decoderFor('utf-8', { fatal: true }).decode(data)
  } catch {
    return decoderFor('macintosh').decode(data)
  }
}

/**
 * Read all layer records. Each one is kept as a few numbers and its name. Texts and effects are
 * only located, because a page of the list needs them for a few layers.
 */
export async function readLayers(
  source: ImageSource,
  file: PsdFile,
  start: PsdLayerStart,
  { signal }: Readonly<AbortOptions> = {},
): Promise<readonly PsdLayer[]> {
  const { big } = file
  const { count, end } = start
  const layers: PsdLayer[] = []
  const sections: number[] = []
  const reader = new SourceReader(source, start.offset, 4096)
  const damaged = (index: number) =>
    invalidInput(`Layer ${index + 1} of ${count} in this PSD is damaged`)
  const need = (index: number, length: number) => {
    if (reader.position + length > end) throw damaged(index)
  }
  for (let index = 0; index < count; index++) {
    if (index % 64 === 0) throwIfAborted(signal)
    need(index, 18)
    const head = await reader.read(18)
    const place = rectangle(head, 0)
    const channelCount = uint16(head, 16)
    if (channelCount > 64) throw damaged(index)
    need(index, channelCount * (big ? 10 : 6) + 16)
    const channels: { id: number; offset: number; length: number }[] = []
    for (let channel = 0; channel < channelCount; channel++) {
      const id = int16(await reader.read(2), 0)
      channels.push({ id, offset: 0, length: await readLength(reader, big) })
    }
    const settings = Uint8Array.from(await reader.read(16))
    if (ascii(settings, 0, 4) !== '8BIM') throw damaged(index)
    const flags = settings[10] ?? 0
    const extraEnd = reader.position + uint32(settings, 12)
    if (extraEnd > end) throw damaged(index)
    // Every part has its own length, and none may leave the record.
    const part = (length: number) => {
      if (reader.position + length > extraEnd) throw damaged(index)
      return length
    }
    let masks: Masks = { maskOff: false, fromPath: false }
    let name = ''
    if (reader.position + 8 <= extraEnd) {
      const maskLength = part(await readLength(reader, false))
      const afterMask = reader.position + maskLength
      masks = parseMasks(Uint8Array.from(await reader.read(Math.min(maskLength, 128))))
      reader.position = afterMask
      part(4)
      reader.skip(part(await readLength(reader, false)))
      if (reader.position < extraEnd) {
        const nameLength = part(await reader.readByte())
        name = oldName(await reader.read(nameLength))
        reader.position = Math.min(extraEnd, reader.position + ((4 - ((nameLength + 1) % 4)) % 4))
      }
    }
    let kind: PsdLayerKind = 'pixels'
    let adjustment: string | undefined
    let filled = false
    let path = false
    let section = 0
    let groupBlend: string | undefined
    let fill = 255
    let text: Span | undefined
    let effects: Span | undefined
    await eachBlock(reader, extraEnd, big, async (key, block) => {
      const { length } = block
      if (key === 'luni' && length >= 4)
        name = unicodeString(await reader.read(Math.min(length, 4 + 2 * maximumName)))
      else if ((key === 'lsct' || key === 'lsdk') && length >= 4) {
        const divider = await reader.read(Math.min(length, 12))
        section = uint32(divider, 0)
        // A group that lets its layers blend with those below says so only here.
        if (length >= 12) groupBlend = ascii(divider, 8, 4)
      } else if (key === 'iOpa' && length >= 1) fill = await reader.readByte()
      else if (key === 'TySh' || key === 'tySh') {
        kind = 'text'
        if (key === 'TySh') text = block
      } else if (key === 'lfx2' || key === 'lmfx' || (key === 'lrFX' && !effects)) effects = block
      else if (key === 'vmsk' || key === 'vsms') path = true
      else if (key === 'vscg') filled = path = true
      else if (fills.has(key)) filled = true
      else if (smartObjects.has(key)) kind = 'smart-object'
      else if (Object.hasOwn(adjustments, key)) adjustment ??= adjustments[key]
    })
    reader.position = extraEnd
    if (section === 1 || section === 2) kind = 'group'
    else if (kind === 'pixels' && adjustment) kind = 'adjustment'
    else if (kind === 'pixels' && filled) kind = path ? 'shape' : 'fill'
    sections.push(section)
    let { mask, drawnMask } = masks
    // The transparency of a shape has its outline already.
    if (masks.fromPath && (kind === 'shape' || kind === 'fill')) {
      mask = drawnMask
      drawnMask = undefined
    }
    layers.push({
      ...place,
      ...(mask ? { mask } : {}),
      ...(drawnMask ? { drawnMask } : {}),
      maskOff: masks.maskOff,
      index,
      name,
      kind,
      ...(kind === 'adjustment' && adjustment ? { adjustment } : {}),
      channels,
      blend: groupBlend ?? ascii(settings, 4, 4),
      opacity: settings[8] ?? 255,
      fill,
      visible: !(flags & 2),
      clipped: settings[9] === 1,
      ...(text ? { text } : {}),
      ...(effects ? { effects } : {}),
      shown: true,
    })
  }
  // The pixels follow the records, layer by layer.
  let offset = reader.position
  for (const { channels } of layers)
    for (const channel of channels) {
      channel.offset = offset
      offset += channel.length
    }
  if (offset > end)
    throw invalidInput('The layers of this PSD say that they have more pixels than the file holds')
  return groupLayers(layers, sections)
}

/** The end of a group lies below its layers, and the group itself above them. */
function groupLayers(layers: readonly PsdLayer[], sections: readonly number[]): PsdLayer[] {
  const open: PsdLayer[] = []
  for (let index = layers.length - 1; index >= 0; index--) {
    const layer = layers[index]
    if (!layer) continue
    const group = open.at(-1)
    if (sections[index] === 3) {
      open.pop()
      continue
    }
    if (group) {
      layer.group = group
      layer.shown = group.shown && group.visible
    }
    if (layer.kind === 'group') open.push(layer)
  }
  const listed = layers.filter((_, index) => sections[index] !== 3)
  for (const [index, layer] of listed.entries()) layer.index = index
  return listed
}
