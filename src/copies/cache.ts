import { crc32 } from '../codecs/crc32.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import { reduce } from '../locate/features.ts'
import {
  arrayValue,
  finiteNumber,
  positiveInteger,
  recordValue,
  requiredString,
} from '../scientific/input-values.ts'
import { label } from './picture.ts'
import type { CopyFile, CopyLink, Entry } from './types.ts'

const maxViews = 128 * 160 * 160
const maxHeader = 16 * 1024 * 1024
const maxIndex = maxViews + maxHeader + 12
const magic = 0x33595043
export interface Failure {
  file: string
  stamp: string
  message: string
}
export interface Cache {
  entries: Entry[]
  links: CopyLink[]
  failed: Failure[]
}

export function save(batch: Entry[]) {
  const entries = batch.map((e) => ({
    ...e,
    gray: Math.max(e.gray.width, e.gray.height) <= 160 ? e.gray : reduce(e.gray, 64),
  }))
  const header = new TextEncoder().encode(
    JSON.stringify({
      entries: entries.map(({ gray, ...rest }) => ({ ...rest, w: gray.width, h: gray.height })),
    }),
  )
  if (header.length > maxHeader)
    throw limitExceeded('Split the folder to keep index details under 16 MiB.')
  const bytes = new Uint8Array(
    12 + header.length + entries.reduce((n, e) => n + e.gray.data.length, 0),
  )
  const view = new DataView(bytes.buffer)
  view.setUint32(0, magic, true)
  view.setUint32(4, header.length, true)
  bytes.set(header, 12)
  let offset = 12 + header.length
  for (const e of entries) {
    bytes.set(e.gray.data, offset)
    offset += e.gray.data.length
  }
  view.setUint32(8, crc32(bytes.subarray(12)), true)
  return bytes
}

function bad(): never {
  throw invalidInput('Rebuild the copies index.')
}
function facts(value: unknown): CopyFile {
  const { file, width, height, bytes, format, jpegQuality, exifDate, note } = recordValue(
    value,
    'file',
  )
  const details = recordValue(value, 'file')
  const address = recordValue(details.picture, 'address')
  const { page, frame, dataset } = address
  const picture = {
    file: requiredString(address.file, 'file'),
    ...(page !== undefined ? { page: positiveInteger(page, 'page') } : {}),
    ...(frame !== undefined ? { frame: index(frame) } : {}),
    ...(dataset !== undefined ? { dataset: index(dataset) } : {}),
  }
  if (label(picture) !== file) bad()
  return {
    picture,
    ...(details.reduced === true ? { reduced: true } : {}),
    file: requiredString(file, 'name'),
    width: positiveInteger(width, 'width'),
    height: positiveInteger(height, 'height'),
    bytes: positiveInteger(bytes, 'size'),
    format: requiredString(format, 'format'),
    ...(jpegQuality !== undefined ? { jpegQuality: positiveInteger(jpegQuality, 'quality') } : {}),
    ...(exifDate !== undefined ? { exifDate: requiredString(exifDate, 'date') } : {}),
    ...(note !== undefined ? { note: requiredString(note, 'note') } : {}),
  }
}
export function index(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) bad()
  return value
}
export function readLink(value: unknown): CopyLink {
  const { from, to, step, kind, mirrored, inverted, scale, turn, same, share, corners } =
    recordValue(value, 'link')
  if (
    (step !== 'bytes' && step !== 'pixels' && step !== 'hash' && step !== 'locate') ||
    (kind !== 'identical' &&
      kind !== 'equal-pixels' &&
      kind !== 'resized' &&
      kind !== 'reencoded' &&
      kind !== 'turned' &&
      kind !== 'mirrored' &&
      kind !== 'inside' &&
      kind !== 'shared' &&
      kind !== 'variant' &&
      kind !== 'edited') ||
    typeof same !== 'number' ||
    same < 0 ||
    same > 1 ||
    typeof share !== 'number' ||
    share < 0 ||
    share > 1 ||
    typeof scale !== 'number' ||
    scale <= 0 ||
    typeof turn !== 'number' ||
    Math.abs(turn) > 180 ||
    typeof mirrored !== 'boolean' ||
    typeof inverted !== 'boolean'
  )
    bad()
  const points = arrayValue(corners, 'corners')
  if (points.length !== 4) bad()
  return {
    from: requiredString(from, 'from'),
    to: requiredString(to, 'to'),
    step,
    kind,
    mirrored,
    inverted,
    scale: finiteNumber(scale, 'scale'),
    turn: finiteNumber(turn, 'turn'),
    same: finiteNumber(same, 'same'),
    share: finiteNumber(share, 'share'),
    corners: points.map((point) => {
      const { x, y } = recordValue(point, 'point')
      return { x: finiteNumber(x, 'x'), y: finiteNumber(y, 'y') }
    }),
  }
}
export function load(bytes: Uint8Array): Entry[] {
  if (bytes.length < 12 || bytes.length > maxIndex) bad()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const length = view.getUint32(4, true)
  if (
    view.getUint32(0, true) !== magic ||
    length > maxHeader ||
    length + 12 > bytes.length ||
    view.getUint32(8, true) !== crc32(bytes.subarray(12))
  )
    bad()
  let offset = 12 + length
  const header = recordValue(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(12, offset))),
    'index',
  )
  const list = arrayValue(header.entries, 'entries')
  if (list.length > 128) bad()
  const entries = list.map((value) => {
    const item = recordValue(value, 'entry')
    const { stamp, digest, pixels, hash } = item
    const width = positiveInteger(item.w, 'w'),
      height = positiveInteger(item.h, 'h')
    if (
      width > 160 ||
      height > 160 ||
      typeof stamp !== 'string' ||
      typeof digest !== 'string' ||
      typeof pixels !== 'string' ||
      typeof hash !== 'string' ||
      !/^[a-f0-9]{16}$/.test(hash)
    )
      bad()
    const members = arrayValue(item.members, 'members').map((value) => {
      const [file, id] = arrayValue(value, 'member')
      if (typeof file !== 'string' || typeof id !== 'string') bad()
      return [file, id] as const
    })
    const data = bytes.subarray(offset, offset + width * height)
    offset += width * height
    return {
      facts: facts(item.facts),
      members,
      stamp,
      digest,
      pixels,
      hash,
      gray: { width, height, data },
    }
  })
  if (offset !== bytes.length) bad()
  return entries
}
export function failure(value: unknown): Failure {
  const { file, stamp, message } = recordValue(value, 'failure')
  return {
    file: requiredString(file, 'file'),
    stamp: typeof stamp === 'string' ? stamp : bad(),
    message: requiredString(message, 'message'),
  }
}
