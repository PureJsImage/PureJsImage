import { readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import sharp from 'sharp'

sharp.cache(false)
sharp.concurrency(1)

export interface Plane {
  width: number
  height: number
  data: Uint8Array
}
export type Back = (x: number, y: number) => [number, number]
export interface Pair {
  name: string
  part: Plane
  whole: Plane
  back?: Back
  box?: [number, number, number, number]
  measured?: Uint16Array | Float32Array
}

export function seed(file: string) {
  let h = 73119
  for (const c of basename(file)) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return h >>> 0
}

export function sources(root: string, held: boolean) {
  const list = (dir: string) =>
    readdirSync(join(root, dir))
      .sort()
      .filter((f) => f.endsWith('.png'))
      .map((f) => join(root, dir, f))
  const photos = [...list('clic2025/final-test'), ...list('clic2025/training')]
  const screens = [...list('gb82-sc'), ...list('qoi-benchmark/screenshot_web')]
  const more = [...list('CID22/CID22-512/training'), ...list('CID22/CID22-512/validation')]
  const keep = (file: string) => (seed(file) % 3 === 0) === held
  return {
    test: [...photos, ...screens, ...more.slice(0, 60)].filter(keep),
    screens: screens.filter(keep),
    extra: [...more.slice(60), ...list('kadid10k'), ...list('gb82')].filter(keep),
  }
}

export async function gray(image: ReturnType<typeof sharp>): Promise<Plane> {
  const {
    data,
    info: { width, height },
  } = await image.removeAlpha().greyscale().raw().toBuffer({ resolveWithObject: true })
  return { data, width, height }
}
export const read = (file: string) =>
  gray(sharp(file).resize(960, 960, { fit: 'inside', withoutEnlargement: true }))
export const load = (p: Plane) =>
  sharp(p.data, { raw: { width: p.width, height: p.height, channels: 1 } })
const identity: Back = (x, y) => [x, y]
function paste(page: Plane, p: Plane, left: number, top: number) {
  const data = Uint8Array.from(page.data)
  for (let y = 0; y < p.height; y++)
    data.set(p.data.subarray(y * p.width, (y + 1) * p.width), (top + y) * page.width + left)
  return { ...page, data }
}

export async function* pairs(file: string, pageFile: string, other: Plane): AsyncGenerator<Pair> {
  const whole = await read(file)
  const { width: w, height: h } = whole
  let state = seed(file)
  function noise() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  async function jpeg(name: string, image: ReturnType<typeof sharp>, back: Back, quality = 85) {
    return { name, part: await gray(sharp(await image.jpeg({ quality }).toBuffer())), whole, back }
  }
  for (const [name, f, q] of [
    ['half', 0.5, 80],
    ['quarter', 0.25, 50],
    ['bright', 0.7, 80],
    ['cover', 0.7, 80],
  ] as const) {
    const width = Math.round(w * f),
      height = Math.round(h * f)
    let img = load(whole).resize(width, height, { fit: 'fill' })
    if (name === 'bright') img = img.linear(1.38, -18)
    if (name === 'cover')
      img = img.composite([
        {
          input: {
            create: {
              width: Math.round(width * 0.45),
              height: Math.round(height * 0.4),
              channels: 3,
              background: '#808080',
            },
          },
          left: Math.round(width * 0.3),
          top: Math.round(height * 0.35),
        },
      ])
    yield await jpeg(name, img, (x, y) => [(x * w) / width, (y * h) / height], q)
  }
  for (const f of [0.8, 0.5, 0.25, 0.7, 0.6]) {
    const width = Math.round(w * f),
      height = Math.round(h * f),
      left = Math.round((w - width) * 0.37),
      top = Math.round((h - height) * 0.61)
    const img = load(whole).extract({ left, top, width, height })
    if (f === 0.7) {
      const a = Math.round(width / 2),
        b = Math.round(height / 2)
      yield await jpeg(
        'grayCrop',
        img.resize(a, b, { fit: 'fill' }),
        (x, y) => [left + (x * width) / a, top + (y * height) / b],
        45,
      )
    } else if (f === 0.6)
      yield await jpeg(
        'cropTurn40',
        load(await gray(img)).rotate(90),
        (x, y) => [left + y, top + height - x],
        40,
      )
    else yield await jpeg(`crop${f * 100}`, img, (x, y) => [left + x, top + y])
  }
  yield await jpeg('turn90', load(whole).rotate(90), (x, y) => [y, h - x])
  yield await jpeg('mirror', load(whole).flop(), (x, y) => [w - x, y])
  const t = (7 * Math.PI) / 180,
    c = Math.cos(t),
    s = Math.sin(t)
  const turned = await jpeg('turn7', load(whole).rotate(7, { background: 'white' }), identity)
  const cx = turned.part.width / 2,
    cy = turned.part.height / 2
  yield {
    ...turned,
    back: (x, y) => [c * (x - cx) + s * (y - cy) + w / 2, -s * (x - cx) + c * (y - cy) + h / 2],
  }
  const page = await gray(sharp(pageFile).resize(1280, 800, { position: 'top' }))
  const scale = Math.min(576 / w, 480 / h),
    a = Math.round(w * scale),
    b = Math.round(h * scale)
  const small = await gray(load(whole).resize(a, b, { fit: 'fill' }))
  const left = Math.round((1280 - a) * 0.7),
    top = Math.round((800 - b) * 0.4)
  const part = paste(page, small, left, top)
  const box: [number, number, number, number] = [left, top, left + a, top + b]
  yield {
    name: 'screen',
    whole,
    part,
    box,
    back: (x, y) => [((x - left) * w) / a, ((y - top) * h) / b],
  }
  const background = await gray(load(other).resize(1280, 800, { fit: 'fill' }))
  yield {
    name: 'shared',
    part,
    whole: paste(background, small, 70, 210),
    box,
    back: (x, y) => [x - left + 70, y - top + 210],
  }
  const stretched = Math.round(w * 1.14)
  yield await jpeg('stretch', load(whole).resize(stretched, h, { fit: 'fill' }), (x, y) => [
    (x * w) / stretched,
    y,
  ])
  const back: Back = (x, y) => [x / (1 + (0.035 * y) / h), y / (1 + (0.035 * y) / h)]
  const warped = new Uint8Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const z = 1 + (0.035 * (y + 0.5)) / h
      warped[y * w + x] = whole.data[Math.floor((y + 0.5) / z) * w + Math.floor((x + 0.5) / z)] ?? 0
    }
  yield { name: 'perspective', part: { ...whole, data: warped }, whole, back }
  yield await jpeg(
    'frame',
    load(whole).extend({ top: 30, left: 30, right: 30, bottom: 30, background: 'white' }),
    (x, y) => [x - 30, y - 30],
  )
  yield await jpeg('blur', load(whole).blur(1.6), identity)
  for (const name of ['noise', 'inverse', 'uint16', 'float']) {
    const data = Uint8Array.from(whole.data, (v) =>
      name === 'inverse'
        ? 255 - v
        : name === 'noise'
          ? Math.max(0, Math.min(255, v + 30 * noise() - 15))
          : v,
    )
    const measured =
      name === 'uint16'
        ? Uint16Array.from(data, (v) => 900 + v * 210)
        : name === 'float'
          ? Float32Array.from(data, (v) => v * 0.013 - 30)
          : undefined
    yield {
      name,
      part: { ...whole, data },
      whole,
      back: identity,
      ...(measured ? { measured } : {}),
    }
  }
  const header = { width: 1280, height: 85, data: new Uint8Array(1280 * 85).fill(80) }
  for (let y = 24; y < 53; y++) header.data.fill(190, y * 1280 + 24, y * 1280 + 360)
  yield { name: 'layout', part: paste(page, header, 0, 0), whole: paste(background, header, 0, 0) }
  const plain = { ...whole, data: new Uint8Array(w * h).fill(90) }
  yield { name: 'plain', part: plain, whole: plain }
  const pattern = (step: number) => ({
    ...whole,
    data: Uint8Array.from(
      whole.data,
      (_, i) => ((Math.floor((i % w) / step) + Math.floor(i / w / step)) % 2) * 255,
    ),
  })
  yield { name: 'tiles', part: pattern(12), whole: pattern(13) }
  // Adjacent disjoint strips of the same field.
  const strip = (top: number) =>
    gray(load(whole).extract({ left: 0, top, width: w, height: Math.floor(h / 2) }))
  yield { name: 'strips', part: await strip(0), whole: await strip(Math.floor(h / 2)) }
}
