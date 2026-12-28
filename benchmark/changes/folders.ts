// Pairs of folders with known changes, made with sharp.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import sharp, { type Sharp } from 'sharp'
import {
  added,
  drawing,
  type Edited,
  gone,
  leastVisible,
  letter,
  png,
  type Raw,
  rawOf,
  recolored,
  screen,
  visibleIn,
} from './edit.ts'
import { type Half, pool, twinPairs } from './pool.ts'
import type { Random } from './random.ts'
import type { Box, TrueFolder, TruePicture } from './truth.ts'

/** How a picture is saved. Cuts are fractions of the sides. */
interface Saved {
  readonly cut: Box
  readonly scale: number
  /** Brightness is multiplied by `gain`, then raised to `gamma`. */
  readonly gain: number
  readonly gamma: number
  readonly quality: number
  readonly ending: 'jpg' | 'png' | 'webp'
}
const plain: Saved = { cut: [0, 0, 1, 1], scale: 1, gain: 1, gamma: 1, quality: 90, ending: 'jpg' }

const encode = (picture: Sharp, { ending, quality }: Saved) =>
  (ending === 'png'
    ? picture.png({ compressionLevel: 3 })
    : ending === 'webp'
      ? picture.webp({ quality })
      : picture.jpeg({ quality })
  ).toBuffer()

/** The part in pixels that a cut leaves. */
function areaOf({ width, height }: Raw, [x, y, w, h]: Box) {
  const [left, top] = [Math.round(x * width), Math.round(y * height)]
  return {
    left,
    top,
    width: Math.min(width - left, Math.round(w * width)),
    height: Math.min(height - top, Math.round(h * height)),
  }
}

async function save(raw: Raw, how: Saved) {
  const area = areaOf(raw, how.cut)
  let picture = png(raw).extract(area)
  if (how.gain !== 1 || how.gamma !== 1) {
    const { data, width, height } = await rawOf(picture)
    const table = Uint8Array.from({ length: 256 }, (_, i) =>
      Math.max(0, Math.min(255, Math.round(255 * Math.min(1, (i / 255) * how.gain) ** how.gamma))),
    )
    picture = png({ data: Buffer.from(data.map((v) => table[v] ?? 0)), width, height })
  }
  if (how.scale !== 1)
    picture = picture.resize({ width: Math.max(8, Math.round(area.width * how.scale)) })
  return encode(picture, how)
}

/** Where a box of the full picture is after saving. */
async function boxAfter(raw: Raw, how: Saved, [x, y, w, h]: Box, bytes: Buffer): Promise<Box> {
  const area = areaOf(raw, how.cut)
  const { width = 0, height = 0 } = await sharp(bytes).metadata()
  const [sx, sy] = [width / area.width, height / area.height]
  return [(x - area.left) * sx, (y - area.top) * sy, w * sx, h * sy]
}

/** Ways to save a picture again that change nothing. */
function savedAgain(random: Random, kind: string): Saved {
  const strip = () => (random.chance(0.55) ? random.between(0.015, 0.11) : 0)
  const [left, top] = [strip(), strip()]
  const ending = random.pick(['jpg', 'jpg', 'jpg', 'webp', 'png'] as const)
  const base = { ...plain, ending, quality: random.whole(48, 93) }
  if (kind === 'smaller') return { ...base, scale: random.between(0.3, 0.92) }
  if (kind === 'brighter')
    return { ...base, gain: random.between(0.92, 1.14), gamma: random.between(0.86, 1.14) }
  if (kind === 'cut')
    return {
      ...base,
      cut: [left, top, 1 - left - strip(), 1 - top - Math.max(strip(), left || top ? 0 : 0.04)],
      scale: random.chance(0.6) ? random.between(0.4, 0.95) : 1,
    }
  if (kind === 'all')
    return {
      ...base,
      cut: [left, top, 1 - left - strip(), 1 - top - strip()],
      scale: random.between(0.4, 0.9),
      gain: random.between(0.95, 1.1),
    }
  return base
}

const describe = ({ cut, scale, gain, gamma, quality, ending }: Saved) =>
  [
    `${ending} ${quality}`,
    ...(scale === 1 ? [] : [`scale ${scale.toFixed(2)}`]),
    ...(cut[2] === 1 && cut[3] === 1 ? [] : [`cut to ${cut.map((v) => v.toFixed(2)).join(' ')}`]),
    ...(gain === 1 && gamma === 1 ? [] : [`gain ${gain.toFixed(2)} gamma ${gamma.toFixed(2)}`]),
  ].join(', ')

const names = [
  (i: number) => `A-${101 + i}`,
  (i: number) => `IMG_${String(2031 + 3 * i).padStart(4, '0')}`,
  (i: number) => `products/item ${i + 1}`,
  (i: number) =>
    [
      'front',
      'back',
      'detail',
      'box',
      'label',
      'manual',
      'hand',
      'street',
      'shop',
      'tools',
      'roof',
      'garden',
      'desk',
      'gate',
      'stairs',
      'plan',
      'window',
      'lamp',
      'night',
      'river',
    ][i] ?? `more-${i}`,
] as const

export interface FolderPlan {
  readonly name: string
  readonly half: Half
  /** Nothing changed at all. */
  readonly unchanged?: boolean
}

export async function makeFolders(
  random: Random,
  root: string,
  plan: FolderPlan,
): Promise<TrueFolder> {
  const photos = random.shuffle(pool('photos', plan.half))
  const screens = random.shuffle(pool('screens', plan.half))
  const twins = random.shuffle(twinPairs(plan.half))
  const naming = random.pick(names)
  let count = 0
  const nextName = () => naming(count++)
  const pictures: TruePicture[] = []
  const write = (folder: 'old' | 'new', file: string, bytes: Uint8Array) => {
    const path = join(root, folder, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, bytes)
  }
  /** A photo, a part of a long screenshot, or a drawing, up to about 1600 pixels. */
  async function base(): Promise<Raw> {
    const kind = random.next()
    if (kind < 0.1) {
      const made = await (random.chance(0.5) ? drawing(random) : screen(random))
      if (made) return made.before
    }
    if (kind < 0.18) {
      const file = random.pick(screens)
      const { width = 0, height = 0 } = await sharp(file).metadata()
      const tall = Math.min(height, Math.round(width * random.between(0.6, 1.1)))
      return rawOf(
        sharp(file)
          .extract({ left: 0, top: random.whole(0, height - tall), width, height: tall })
          .resize({ width: Math.min(width, 1400) }),
      )
    }
    const file = photos.pop()
    if (!file) throw new Error('Not enough photos')
    const { width = 0, height = 0 } = await sharp(file).metadata()
    const longest = Math.max(width, height)
    const wanted = Math.min(longest, random.whole(700, 1700))
    return rawOf(sharp(file).resize({ width: Math.round((width * wanted) / longest) }))
  }
  const first = (): Saved => ({
    ...plain,
    quality: random.whole(84, 95),
    ending: random.chance(0.15) ? 'png' : 'jpg',
  })
  async function put(raw: Raw, name = nextName()) {
    const how = first()
    const file = `${name}.${how.ending}`
    write('old', file, await save(raw, how))
    return { name, file, how }
  }
  async function same(kind: string) {
    const raw = await base()
    const old = await put(raw)
    const how = savedAgain(random, kind)
    const file = `${old.name}.${how.ending}`
    write('new', file, await save(raw, how))
    pictures.push({
      old: old.file,
      new: file,
      verdict: ['same'],
      made: `${kind}: ${describe(how)}`,
    })
  }
  async function untouched() {
    const raw = await base()
    const how = first()
    const file = `${nextName()}.${how.ending}`
    const bytes = await save(raw, how)
    write('old', file, bytes)
    write('new', file, bytes)
    pictures.push({ old: file, new: file, verdict: ['same'], made: 'same bytes' })
  }
  async function edited(renamed = false) {
    for (;;) {
      const how = savedAgain(
        random,
        random.pick(['again', 'again', 'smaller', 'brighter', 'cut', 'all']),
      )
      const kind = random.next()
      let made: Edited | undefined
      if (kind < 0.12) made = await drawing(random)
      else if (kind < 0.24) made = await screen(random)
      else
        made = await random.pick([letter, letter, gone, gone, added, recolored])(
          random,
          await base(),
        )
      if (!made) continue
      const { before, after, box } = made
      const area = areaOf(before, how.cut)
      if (
        box[0] < area.left ||
        box[1] < area.top ||
        box[0] + box[2] > area.left + area.width ||
        box[1] + box[3] > area.top + area.height
      )
        continue
      const bytes = await save(after, how)
      const twin = await save(before, how)
      const place = await boxAfter(before, how, box, bytes)
      const visible = visibleIn(await rawOf(sharp(bytes)), await rawOf(sharp(twin)), place)
      // Nobody could see a smaller change in the finished file.
      if (visible < leastVisible) continue
      const old = await put(before)
      const file = renamed ? `renamed/${nextName()}.${how.ending}` : `${old.name}.${how.ending}`
      write('new', file, bytes)
      pictures.push({
        old: old.file,
        new: file,
        verdict: ['edited'],
        made: `${made.made}, ${describe(how)}${renamed ? ', renamed' : ''}`,
        box: { old: box, new: place },
        visible: Math.round(visible),
      })
      return
    }
  }
  async function exchanged() {
    const [one, two] = [await base(), await base()]
    const [a, b] = [await put(one), await put(two)]
    for (const [name, raw, was, old] of [
      [a.name, two, b.file, a.file],
      [b.name, one, a.file, b.file],
    ] as const) {
      const how = savedAgain(random, random.pick(['again', 'smaller', 'cut']))
      write('new', `${name}.${how.ending}`, await save(raw, how))
      pictures.push({
        old,
        new: `${name}.${how.ending}`,
        verdict: ['other'],
        was,
        made: `exchanged, ${describe(how)}`,
      })
    }
  }
  async function other() {
    const old = await put(await base())
    const how = savedAgain(random, random.pick(['again', 'smaller']))
    write('new', `${old.name}.${how.ending}`, await save(await base(), how))
    pictures.push({
      old: old.file,
      new: `${old.name}.${how.ending}`,
      verdict: ['other'],
      made: 'another photo',
    })
  }
  async function twin() {
    const pair = twins.pop()
    if (!pair) return
    const [one, two] = await Promise.all(
      pair.map((file) => rawOf(sharp(file).resize({ width: 1100, withoutEnlargement: true }))),
    )
    if (!one || !two) return
    const old = await put(one)
    const how = savedAgain(random, 'again')
    write('new', `${old.name}.${how.ending}`, await save(two, how))
    pictures.push({
      old: old.file,
      new: `${old.name}.${how.ending}`,
      verdict: ['other', 'unclear'],
      made: `twin ${pair.map((file) => file.split('/').at(-1)).join(' and ')}`,
    })
  }
  async function renamed(folder: boolean) {
    const raw = await base()
    const old = await put(raw)
    const how = savedAgain(random, random.pick(['again', 'smaller', 'cut']))
    const file = folder ? `archive/${old.name}.${how.ending}` : `${nextName()}.${how.ending}`
    write('new', file, await save(raw, how))
    pictures.push({
      old: old.file,
      new: file,
      verdict: ['moved'],
      made: `renamed, ${describe(how)}`,
    })
  }
  async function turned(kind: 'mirrored' | 'turned') {
    const raw = await base()
    const old = await put(raw)
    const how = savedAgain(random, random.pick(['again', 'smaller']))
    const angle = random.pick([90, 180, 270])
    const next = await rawOf(kind === 'mirrored' ? png(raw).flop() : png(raw).rotate(angle))
    write('new', `${old.name}.${how.ending}`, await save(next, how))
    pictures.push({
      old: old.file,
      new: `${old.name}.${how.ending}`,
      verdict: [kind],
      made: kind === 'turned' ? `turned by ${angle}` : 'mirrored',
    })
  }
  async function alone(folder: 'old' | 'new') {
    const how = first()
    const file = `${nextName()}.${how.ending}`
    write(folder, file, await save(await base(), how))
    pictures.push(
      folder === 'old'
        ? { old: file, verdict: ['gone'], made: 'only in the old folder' }
        : { new: file, verdict: ['new'], made: 'only in the new folder' },
    )
  }
  async function damaged() {
    const old = await put(await base())
    write('new', `${old.name}.jpg`, Buffer.from('This is no picture.'))
    pictures.push({
      old: old.file,
      new: `${old.name}.jpg`,
      verdict: ['failed'],
      made: 'damaged file',
    })
  }
  const kinds = ['again', 'smaller', 'brighter', 'cut', 'all']
  const steps: (() => Promise<void>)[] = [untouched, ...kinds.map((kind) => () => same(kind))]
  if (!plan.unchanged) {
    steps.push(edited, edited, edited, edited, other, twin)
    if (random.chance(0.6)) steps.push(exchanged)
    if (random.chance(0.6)) steps.push(() => renamed(random.chance(0.4)))
    if (random.chance(0.35)) steps.push(() => edited(true))
    if (random.chance(0.6)) steps.push(() => turned('mirrored'))
    if (random.chance(0.4)) steps.push(() => turned('turned'))
    if (random.chance(0.4)) steps.push(() => alone('old'))
    if (random.chance(0.4)) steps.push(() => alone('new'))
    if (random.chance(0.25)) steps.push(damaged)
  } else for (const kind of random.shuffle(kinds)) steps.push(() => same(kind))
  for (const step of random.shuffle(steps)) await step()
  return { kind: 'folder', name: plan.name, pictures }
}

/** One picture and a copy of it at another size, for the count of false alarms. */
export async function makeUnchanged(random: Random, root: string, half: Half) {
  const files = [...pool('photos', half), ...pool('screens', half)]
  for (const [index, file] of files.entries()) {
    const { width = 0, height = 0 } = await sharp(file).metadata()
    const tall = Math.min(height, 2 * width)
    const raw = await rawOf(sharp(file).extract({ left: 0, top: 0, width, height: tall }))
    const how = savedAgain(
      random,
      random.pick(['smaller', 'smaller', 'smaller', 'cut', 'all', 'brighter']),
    )
    const name = String(index + 1).padStart(3, '0')
    for (const [folder, bytes, ending] of [
      ['old', await save(raw, { ...plain, quality: 92 }), 'jpg'],
      ['new', await save(raw, how), how.ending],
    ] as const) {
      mkdirSync(join(root, folder), { recursive: true })
      writeFileSync(join(root, folder, `${name}.${ending}`), bytes)
    }
    writeFileSync(join(root, `${name}.txt`), `${file}\n${describe(how)}\n`)
  }
  return files.length
}
