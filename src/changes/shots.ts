import { throwIfAborted } from '../abort.ts'
import { Canvas, type Colors } from '../blocks/results/canvas.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import type { SheetPicture } from '../sheet/pairs.ts'
import { pngOf, sheetPng } from '../sheet/png.ts'
import { fits, modelSize } from '../view/model-sizes.ts'
import type { Box } from './places.ts'
import { half, type Planes } from './planes.ts'
import type { Picture } from './read.ts'
import type { ChangedPart, ChangeOptions } from './types.ts'

interface Room {
  readonly width: number
  readonly height: number
}

/** Reads parts of one picture, each at most as large as the room. No box stands for all of it. */
export type Shoot = (boxes: readonly (Box | undefined)[], room: Room) => Promise<Colors[]>

/** Something that changed, as the reader of the report should see it. */
export interface Scene {
  readonly name: string
  /** What happened, in a word. */
  readonly what: string
  readonly old?: Shoot
  readonly new?: Shoot
  /** The changed places, the strongest first. Without any, the whole pictures are shown. */
  readonly places: readonly { readonly old: Box; readonly new: Box }[]
}

const clip = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v)

/** A part of the planes as red, green and blue. */
function colorsOf(planes: Planes, [x, y, width, height]: Box): Colors {
  const data = new Uint8Array(3 * width * height)
  const { width: across, data: light, blue, red } = planes
  const pitch = half(across)
  let at = 0
  for (let row = y; row < y + height; row++)
    for (let column = x; column < x + width; column++, at += 3) {
      const l = light[row * across + column] ?? 0
      const c = (row >> 1) * pitch + (column >> 1)
      const b = ((blue[c] ?? 0) - 128) / 0.564
      const r = ((red[c] ?? 0) - 128) / 0.713
      data[at] = clip(l + r + 0.5)
      data[at + 1] = clip(l - (0.299 * r + 0.114 * b) / 0.587 + 0.5)
      data[at + 2] = clip(l + b + 0.5)
    }
  return { data, width, height }
}

const scaleFor = (width: number, height: number, room: Room) =>
  Math.min(1, room.width / width, room.height / height)

/** The place with some of what is around it, inside of a picture or page of this size. */
export function wider([x, y, w, h]: Box, width: number, height: number, least = 40): Box {
  const [left, top] = [Math.max(least, w * 0.4), Math.max(least, h * 0.4)]
  const from = [Math.max(0, Math.floor(x - left)), Math.max(0, Math.floor(y - top))] as const
  const right = Math.min(width, Math.ceil(x + w + left))
  const bottom = Math.min(height, Math.ceil(y + h + top))
  return [...from, Math.max(1, right - from[0]), Math.max(1, bottom - from[1])]
}

/** Shows parts of a picture that is decoded once for all of them. */
export async function shootPicture(
  picture: Picture,
  boxes: readonly (Box | undefined)[],
  room: Room,
): Promise<Colors[]> {
  const { width, height } = picture
  const wanted = boxes.map((box): Box => (box ? wider(box, width, height) : [0, 0, width, height]))
  const scale = Math.max(...wanted.map(([, , w, h]) => scaleFor(w, h, room)))
  const planes = await picture.read(
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  )
  const [sx, sy] = [planes.width / width, planes.height / height]
  return wanted.map(([x, y, w, h]) => {
    const [left, top] = [Math.floor(x * sx), Math.floor(y * sy)]
    const part = colorsOf(planes, [
      left,
      top,
      Math.max(1, Math.min(planes.width, Math.round((x + w) * sx)) - left),
      Math.max(1, Math.min(planes.height, Math.round((y + h) * sy)) - top),
    ])
    return smaller(part, room)
  })
}

/** Takes the mean of whole blocks of pixels until the picture fits. */
export function smaller(part: Colors, room: Room): Colors {
  const by = Math.ceil(1 / scaleFor(part.width, part.height, room) - 0.001)
  if (by < 2) return part
  const width = Math.max(1, Math.floor(part.width / by))
  const height = Math.max(1, Math.floor(part.height / by))
  const data = new Uint8Array(3 * width * height)
  for (let y = 0, at = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let k = 0; k < 3; k++) {
        let [sum, n] = [0, 0]
        for (let v = y * by; v < Math.min(part.height, (y + 1) * by); v++)
          for (let u = x * by; u < Math.min(part.width, (x + 1) * by); u++, n++)
            sum += part.data[3 * (v * part.width + u) + k] ?? 0
        data[at++] = sum / n + 0.5
      }
  return { data, width, height }
}

const mostParts = 100
/** Places of one picture. */
const mostPlaces = 5
const fileName = (name: string) =>
  name
    .replace(/[^\p{L}\p{N}._-]+/gu, '_')
    .replace(/^[_.]+|_+$/gu, '')
    .slice(0, 60) || 'picture'

/** Saves each changed part twice, from before and from after. */
export async function saveParts(
  scenes: readonly Scene[],
  platform: FormatPlatform,
  { signal }: ChangeOptions,
): Promise<{ parts: ChangedPart[]; notes: string[] }> {
  const png = await pngOf(platform)
  const parts: ChangedPart[] = []
  const used = new Map<string, number>()
  let left = 0
  for (const scene of scenes) {
    if (parts.length >= mostParts) {
      left++
      continue
    }
    const plain = fileName(scene.name)
    const times = (used.get(plain) ?? 0) + 1
    used.set(plain, times)
    const name = times > 1 ? `${plain}-${times}` : plain
    const places = scene.places.slice(0, mostPlaces)
    for (const side of ['old', 'new'] as const) {
      const boxes = places.length ? places.map((place) => place[side]) : [undefined]
      const colors = (await scene[side]?.(boxes, { width: 1000, height: 1000 })) ?? []
      for (const [i, canvas] of colors.entries()) {
        throwIfAborted(signal)
        parts.push({
          name: `${name}${places.length > 1 ? `-${i + 1}` : ''}-${side}.png`,
          bytes: await sheetPng(canvas, png, platform),
          mimeType: 'image/png',
          width: canvas.width,
          height: canvas.height,
        })
      }
    }
  }
  const notes = left ? [`The parts of ${left} more pictures were not saved.`] : []
  return { parts, notes }
}

const mostRows = 40
const gap = 8
/** One line of small letters. */
const line = 12

/** The largest pairs that fit in a picture that a model takes without making it smaller. */
function layout(count: number) {
  for (let wide = 400; wide >= 80; wide -= 8) {
    let best:
      | { wide: number; high: number; columns: number; width: number; height: number }
      | undefined
    let least = Infinity
    for (let columns = 1; columns <= 8; columns++) {
      const high = Math.round(0.75 * wide)
      const width = columns * (2 * wide + 2 * gap) + gap
      const height = 2 * gap + line + Math.ceil(count / columns) * (high + line + gap)
      const score = Math.abs(Math.log(width / height))
      if (score >= least || !fits(width, height, modelSize({}))) continue
      least = score
      best = { wide, high, columns, width, height }
    }
    if (best) return best
  }
  return
}

/** Draws the old and the new picture of each scene next to each other. */
export async function drawPairs(
  scenes: readonly Scene[],
  platform: FormatPlatform,
  { signal }: ChangeOptions,
): Promise<{ sheet?: SheetPicture; notes: string[] }> {
  // Two places of a picture tell enough here, and one when there are many pictures.
  const each = scenes.length > 12 ? 1 : 2
  const rows = scenes.flatMap((scene) => {
    const places: (Scene['places'][number] | undefined)[] = scene.places.slice(0, each)
    if (!places.length) places.push(undefined)
    return places.map((place, i) => ({ scene, place, title: i ? `(${i + 1}) ` : '' }))
  })
  const shown = rows.slice(0, mostRows)
  const found = layout(shown.length)
  if (!shown.length || !found) return { notes: [] }
  const png = await pngOf(platform)
  const { wide, high, columns } = found
  const canvas = new Canvas(found.width, found.height)
  canvas.text('Left: old. Right: new.', gap, gap, 1, found.width)
  for (const [i, { scene, place, title }] of shown.entries()) {
    throwIfAborted(signal)
    const x = gap + (i % columns) * (2 * wide + 2 * gap)
    const y = 2 * gap + line + Math.floor(i / columns) * (high + line + gap)
    const label = `${title}${scene.name}: ${scene.what}`
    canvas.text(label, x, y, 1, 2 * wide)
    for (const [k, side] of (['old', 'new'] as const).entries()) {
      const left = x + k * (wide + gap / 2)
      canvas.fill({ x: left, y: y + line - 2, width: wide, height: high }, 48, 48, 48)
      const shoot = scene[side]
      if (!shoot) {
        canvas.text(`Not in the ${side} version`, left + 6, y + line + 6, 1, wide - 8)
        continue
      }
      try {
        const [colors] = await shoot([place?.[side]], { width: wide, height: high })
        if (!colors) continue
        const zoom = Math.max(
          1,
          Math.min(4, Math.floor(Math.min(wide / colors.width, high / colors.height))),
        )
        const [dx, dy] = [wide - zoom * colors.width, high - zoom * colors.height]
        canvas.picture(colors, left + (dx >> 1), y + line - 2 + (dy >> 1), zoom)
      } catch {
        // One picture that cannot be read again must not hide the others.
        throwIfAborted(signal)
        canvas.text('Cannot be read again', left + 6, y + line + 6, 1, wide - 8)
      }
    }
  }
  const { width, height } = canvas
  return {
    sheet: { bytes: await sheetPng(canvas, png, platform), mimeType: 'image/png', width, height },
    notes:
      rows.length > shown.length
        ? [`The sheet shows the first ${shown.length} of ${rows.length} changed places.`]
        : [],
  }
}
