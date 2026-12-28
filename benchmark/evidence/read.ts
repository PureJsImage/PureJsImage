// Small readers for the measured data of the practice answers. The true values come from Python, so each side checks the other.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import type { TaskId } from './tasks.ts'
import type { Grid } from './truth.ts'

export interface Solved {
  readonly answer: readonly string[]
  readonly values: readonly {
    readonly item: string
    readonly name: string
    readonly value: number
    readonly unit?: string
    readonly file: string
    readonly at?: readonly [number, number]
    readonly region?: readonly [number, number, number, number]
    readonly frame?: number
    readonly grid: Grid
    readonly table?: readonly (readonly number[])[]
  }[]
  readonly gaps: readonly {
    readonly item: string
    readonly name: string
    readonly reason: 'not-stated'
  }[]
}
const total = (list: readonly number[]) => list.reduce((sum, one) => sum + one, 0)
const mean = (list: readonly number[]) => total(list) / list.length
const gridOf = (width: number, height: number, values: readonly number[]): Grid => ({
  ...{ width, height },
  values: values.map((one) => (Number.isFinite(one) ? one : null)),
})
function each<T>(width: number, height: number, make: (x: number, y: number) => T) {
  return Array.from({ length: width * height }, (_, i) => make(i % width, Math.floor(i / width)))
}

export function raman(path: string) {
  const bytes = readFileSync(path)
  const start: Record<string, number> = {}
  for (let at = 0; at + 16 <= bytes.length; at += Number(bytes.readBigUInt64LE(at + 8)))
    start[bytes.toString('latin1', at, at + 4)] ??= at + 16
  const at = (name: string) => start[name] ?? Number.NaN
  const channels = bytes.readUInt32LE(60)
  const width = bytes.readUInt32LE(at('WMAP') + 32)
  const height = bytes.readUInt32LE(at('WMAP') + 36)
  const downFirst = (bytes.readUInt32LE(at('WMAP')) & 2) !== 0
  const index = (x: number, y: number) => (downFirst ? x * height + y : y * width + x)
  const shifts = Array.from({ length: channels }, (_, k) =>
    bytes.readFloatLE(at('XLST') + 8 + 4 * k),
  )
  const spectrum = (x: number, y: number) =>
    shifts.map((_, k) => bytes.readFloatLE(at('DATA') + 4 * (index(x, y) * channels + k)))
  const stage = (kind: number, x: number, y: number) => {
    for (
      let i = 0, from = at('ORGN') + 4;
      i < bytes.readUInt32LE(at('ORGN'));
      i++, from += 24 + 8 * width * height
    )
      if ((bytes.readUInt32LE(from) & 0x7fffffff) === kind)
        return bytes.readDoubleLE(from + 24 + 8 * index(x, y))
    return Number.NaN
  }
  return { width, height, shifts, spectrum, stage }
}
type Range = readonly [low: number, high: number]
export function net(
  shifts: readonly number[],
  counts: readonly number[],
  peak: Range,
  beside: Range,
) {
  const inside = (range: Range) =>
    counts.filter((_, k) => (shifts[k] ?? 0) >= range[0] && (shifts[k] ?? 0) <= range[1])
  return total(inside(peak)) - inside(peak).length * mean(inside(beside))
}

function wood(folder: string): Solved {
  const file = 'wood.wdf'
  const map = raman(join(folder, file))
  const all = each(map.width, map.height, (x, y) => {
    const counts = map.spectrum(x, y)
    const a = net(map.shifts, counts, [1084, 1102], [988, 1016])
    const b = net(map.shifts, counts, [1368, 1387], [1470, 1499])
    return { x, y, a, b, ratio: a / b }
  })
  const grid = gridOf(
    map.width,
    map.height,
    all.map((one) => one.ratio),
  )
  const high = all.filter((one) => one.ratio > 2.6)
  return {
    answer: high.map(({ x, y }) => `${x},${y}`),
    gaps: [],
    values: high.flatMap(({ x, y, a, b, ratio }) => {
      const place = { item: `${x},${y}`, file, at: [x, y] as const, grid }
      const counts = map.spectrum(x, y)
      return [
        { ...place, name: 'net-a', value: a },
        { ...place, name: 'net-b', value: b },
        {
          ...place,
          name: 'ratio',
          value: ratio,
          table: map.shifts.map((shift, k) => [shift, counts[k] ?? 0]),
        },
      ]
    }),
  }
}
function mineral(folder: string): Solved {
  const file = 'mineral.wdf'
  const map = raman(join(folder, file))
  const all = each(map.width, map.height, (x, y) => {
    const counts = map.spectrum(x, y)
    const ratio =
      net(map.shifts, counts, [940, 980], [890, 920]) /
      net(map.shifts, counts, [1050, 1095], [1120, 1160])
    return { x, y, ratio }
  })
  const grid = gridOf(
    map.width,
    map.height,
    all.map((one) => one.ratio),
  )
  const high = all.filter((one) => one.ratio > 1.5)
  return {
    answer: high.map(({ x, y }) => `${x},${y}`),
    gaps: all
      .filter((one) => !Number.isFinite(one.ratio))
      .map(({ x, y }) => ({ item: `${x},${y}`, name: 'ratio', reason: 'not-stated' })),
    values: high.flatMap(({ x, y, ratio }) => {
      const place = { item: `${x},${y}`, file, at: [x, y] as const, grid }
      return [
        { ...place, name: 'ratio', value: ratio },
        { ...place, name: 'stage-x', value: map.stage(3, x, y), unit: 'µm' },
        { ...place, name: 'stage-y', value: map.stage(4, x, y), unit: 'µm' },
      ]
    }),
  }
}
function cell(folder: string): Solved {
  const file = 'cell.gsf'
  const bytes = readFileSync(join(folder, file))
  const end = bytes.indexOf(0)
  const text = bytes.toString('latin1', 0, end)
  const field = (name: string) =>
    new RegExp(`^${name}\\s*=\\s*(.*)$`, 'm').exec(text)?.[1]?.trim() ?? ''
  const width = Number(field('XRes'))
  const height = Number(field('YRes'))
  const from = end + 4 - (end % 4)
  const values = each(width, height, (x, y) => bytes.readFloatLE(from + 4 * (y * width + x)))
  const grid = gridOf(width, height, values)
  const part = each(48, 32, (x, y) => ({
    x: x + 150,
    y: y + 40,
    z: values[(y + 40) * width + x + 150] ?? 0,
  }))
  const top = part.reduce((best, one) => (one.z > best.z ? one : best))
  const unit = field('ZUnits')
  const item = `${top.x},${top.y}`
  return {
    answer: [item],
    gaps: [],
    values: [
      {
        ...{
          item: 'region',
          name: 'mean-height',
          value: mean(part.map((one) => one.z)),
          unit,
          file,
          grid,
        },
        region: [150, 40, 48, 32],
      },
      { item, name: 'height', value: top.z, unit, file, at: [top.x, top.y], grid },
    ],
  }
}
function scan(folder: string): Solved {
  const file = 'scan.sxm'
  const bytes = readFileSync(join(folder, file))
  const text = bytes.toString('latin1', 0, bytes.indexOf(':SCANIT_END:'))
  const [width = 0, height = 0] = (/:SCAN_PIXELS:\s+(\d+)\s+(\d+)/.exec(text) ?? [])
    .slice(1)
    .map(Number)
  const channels = (/:DATA_INFO:\n[^\n]*\n([\s\S]*?)\n\s*\n/.exec(text)?.[1] ?? '').split('\n')
  const channel = channels.findIndex((line) => line.includes('Frequency_Shift'))
  const unit = channels[channel]?.trim().split(/\s+/)[2] ?? ''
  const upward = /:SCAN_DIR:\s+up/.test(text)
  const from = bytes.indexOf(Buffer.from([0x1a, 0x04])) + 2 + 8 * channel * width * height
  const values = each(width, height, (x, y) =>
    bytes.readFloatBE(from + 4 * ((upward ? height - 1 - y : y) * width + x)),
  )
  const grid = gridOf(width, height, values)
  const area = (item: string, left: number, top: number) => ({
    ...{ item, name: 'mean', unit, file, grid, region: [left, top, 40, 30] as const },
    value: mean(each(40, 30, (x, y) => values[(y + top) * width + x + left] ?? 0)),
  })
  const both = [area('left', 8, 90), area('right', 80, 8)]
  return {
    answer: [both.toSorted((a, b) => b.value - a.value)[0]?.item ?? ''],
    gaps: [],
    values: both,
  }
}
function field(folder: string): Solved {
  const file = 'field.img'
  const bytes = readFileSync(join(folder, file))
  const text = readFileSync(join(folder, 'field.hdr'), 'latin1')
  const size = (name: string) => Number(new RegExp(`^${name}\\s*=\\s*(\\d+)`, 'm').exec(text)?.[1])
  const [width, height, bands] = [size('samples'), size('lines'), size('bands')]
  const list = (name: string) =>
    (new RegExp(`^${name} = \\{([^}]*)\\}`, 'm').exec(text)?.[1] ?? '').split(',').map(Number)
  const waves = list('wavelength')
  const good = list('bbl')
  const between = (low: number, high: number) =>
    waves.flatMap((wave, k) => (good[k] === 1 && wave >= low && wave <= high ? [k] : []))
  const values = each(width, height, (x, y) => {
    const read = (k: number) => bytes.readUInt16LE(2 * ((y * bands + k) * width + x))
    if (waves.some((_, k) => read(k) === 65535)) return Number.NaN
    const [near, red] = [mean(between(750, 800).map(read)), mean(between(650, 680).map(read))]
    return (near - red) / (near + red)
  })
  const grid = gridOf(width, height, values)
  const all = each(width, height, (x, y) => ({ x, y, index: values[y * width + x] ?? Number.NaN }))
  const high = all.filter((one) => one.index > 0.63)
  return {
    answer: high.map(({ x, y }) => `${x},${y}`),
    gaps: all
      .filter((one) => Number.isNaN(one.index))
      .map(({ x, y }) => ({ item: `${x},${y}`, name: 'index', reason: 'not-stated' })),
    values: high.map(({ x, y, index }) => ({
      ...{ item: `${x},${y}`, name: 'index', value: index, file, grid },
      at: [x, y],
    })),
  }
}
async function samples(path: string, page: number) {
  const picture = sharp(path, { page })
  const { depth } = await picture.metadata()
  // Without this, sharp turns samples of 16 bits into 8 bits.
  if (depth === 'ushort') picture.toColourspace('grey16')
  const { data, info } = await picture
    .raw({ depth: depth === 'float' ? 'float' : 'ushort' })
    .toBuffer({ resolveWithObject: true })
  const step = data.length / (info.width * info.height)
  const read = (i: number) =>
    depth === 'float' ? data.readFloatLE(i * step) : data.readUInt16LE(i * step)
  return {
    width: info.width,
    height: info.height,
    values: each(info.width, info.height, (x, y) => read(y * info.width + x)),
  }
}
async function soil(folder: string): Promise<Solved> {
  const file = 'soil.tif'
  const { width, height, values: stored } = await samples(join(folder, file), 0)
  const values = stored.map((one) => (one === -9999 ? Number.NaN : one))
  const grid = gridOf(width, height, values)
  const sites = { S1: [10, 10], S2: [40, 31], S3: [50, 26], S4: [22, 18], S5: [60, 40] } as const
  const read = Object.entries(sites).map(([item, at]) => ({
    ...{ item, name: 'temperature', unit: '°C', file, at, grid },
    value: values[at[1] * width + at[0]] ?? Number.NaN,
  }))
  return {
    answer: each(width, height, (x, y) =>
      Number.isNaN(values[y * width + x]) ? `${x},${y}` : '',
    ).filter(Boolean),
    gaps: read
      .filter((one) => Number.isNaN(one.value))
      .map(({ item, name }) => ({ item, name, reason: 'not-stated' })),
    values: read.filter((one) => !Number.isNaN(one.value)),
  }
}
async function beads(folder: string): Promise<Solved> {
  const file = 'beads.ome.tif'
  const path = join(folder, file)
  const xml = readFileSync(path).toString('latin1')
  const size = (name: string) => Number(new RegExp(` ${name}="([\\d.]+)"`).exec(xml)?.[1])
  // XYZCT: all slices of red come first, then all slices of green.
  const slices = size('SizeZ')
  const green = await Promise.all(
    Array.from({ length: slices }, (_, z) => samples(path, slices + z)),
  )
  const places = [
    [18, 20],
    [47, 14],
    [76, 33],
    [29, 58],
    [66, 63],
  ] as const
  const found = places.map(([x, y], index) => {
    const bright = green.map(({ width, values }) =>
      Math.max(...each(7, 7, (dx, dy) => values[(y + dy - 3) * width + x + dx - 3] ?? 0)),
    )
    const brightness = Math.max(...bright)
    return {
      item: `bead ${index + 1}`,
      at: [x, y] as const,
      brightness,
      frame: bright.indexOf(brightness),
    }
  })
  // The background is about 120. A bead is much brighter than that.
  const seen = found.filter((one) => one.brightness > 300)
  const depth = (frame: number) => frame * size('PhysicalSizeZ')
  return {
    answer: [seen.toSorted((a, b) => b.frame - a.frame)[0]?.item ?? ''],
    gaps: found
      .filter((one) => !seen.includes(one))
      .map(({ item }) => ({ item, name: 'depth', reason: 'not-stated' })),
    values: seen.flatMap(({ item, at, brightness, frame }) => {
      const slice = green[frame]
      const grid = gridOf(slice?.width ?? 0, slice?.height ?? 0, slice?.values ?? [])
      const place = { item, file, at, frame, grid }
      return [
        { ...place, name: 'depth', value: depth(frame), unit: 'µm' },
        { ...place, name: 'brightness', value: brightness },
      ]
    }),
  }
}

/** The answers to the tasks about measured data. */
export const solvers: Readonly<
  Partial<Record<TaskId, (folder: string) => Solved | Promise<Solved>>>
> = {
  'raman-wood': wood,
  'raman-stage': mineral,
  'height-region': cell,
  'scan-direction': scan,
  'field-cube': field,
  'missing-samples': soil,
  'bead-stack': beads,
}
