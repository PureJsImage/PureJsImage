import { type SampleType, sampleTypes } from './files.ts'
import { seeded, whole } from './random.ts'

/**
 * What a conversion depends on. Every allowed pair of two values appears in at least one case of
 * tests/fixtures/conversions.json. `node scripts/conversions.ts --plan` writes that file.
 */
export const dimensions = {
  type: sampleTypes,
  channels: [1, 2, 3, 4, 5],
  size: ['one pixel', 'odd', 'wide', 'tall', 'large'],
  layout: ['png', 'npy', 'fits', 'tiff rows', 'tiff one strip', 'tiff tiles', 'tiff deflate tiles'],
  extra: ['none', 'turned', 'missing', 'stack'],
  output: ['png', 'jpeg', 'webp', 'avif', 'gif', 'tiff', 'cog', 'npy'],
} as const

type Dimensions = typeof dimensions
export type ConversionCase = { readonly [K in keyof Dimensions]: Dimensions[K][number] }
export type Output = ConversionCase['output']

const names = ['type', 'channels', 'size', 'layout', 'extra', 'output'] as const

/** Width and height as stored. `large` has over 16 megapixels and runs at night. */
export const sizes: Readonly<Record<ConversionCase['size'], readonly [number, number]>> = {
  'one pixel': [1, 1],
  odd: [301, 203],
  wide: [2100, 3],
  tall: [5, 1300],
  large: [4100, 4100],
}

const fitsTypes: readonly SampleType[] = ['uint8', 'int16', 'int32', 'int64', 'float32', 'float64']
export const isPhotoType = (type: SampleType) => type === 'uint8' || type === 'uint16'
export const isTiff = (layout: ConversionCase['layout']) => layout.startsWith('tiff')
/** Outputs that keep the numbers. The others are pictures. */
export const keepsValues = (output: Output) =>
  output === 'npy' || output === 'tiff' || output === 'cog'

/** Files that exist and that the small writers can make. */
export function isAllowed({ type, channels, layout, extra }: ConversionCase) {
  // Gray with alpha, and colors, are photos. Five channels are measurements.
  if (channels > 1 && channels < 5 && !isPhotoType(type)) return false
  if (layout === 'png' && (!isPhotoType(type) || channels > 4)) return false
  if (layout === 'fits' && !fitsTypes.includes(type)) return false
  if ((layout === 'npy' || layout === 'fits') && channels > 1) return false
  if (extra === 'turned') return isTiff(layout) && isPhotoType(type) && channels < 5
  if (extra === 'stack') return layout === 'npy'
  // A marker for whole numbers has a place in TIFF only.
  if (extra === 'missing')
    return channels === 1 && (isTiff(layout) || (type.startsWith('float') && layout !== 'png'))
  return true
}

const value = (item: ConversionCase, name: (typeof names)[number]) => `${name}=${item[name]}`
export function pairsOf(item: ConversionCase): readonly string[] {
  const values = names.map((name) => value(item, name))
  return values.flatMap((a, i) => values.slice(i + 1).map((b) => `${a} ${b}`))
}

/** Every combination that a file can have. */
export function* allCases(): Generator<ConversionCase> {
  for (const type of dimensions.type)
    for (const channels of dimensions.channels)
      for (const size of dimensions.size)
        for (const layout of dimensions.layout)
          for (const extra of dimensions.extra)
            for (const output of dimensions.output) {
              const item = { type, channels, size, layout, extra, output }
              if (isAllowed(item)) yield item
            }
}

/**
 * A short list that covers every allowed pair. The cases that cover most come first, so the start
 * of the list is a good sample. Large files come last and only cover their own pairs.
 */
export function planCases(seed = 1): readonly ConversionCase[] {
  const random = seeded(seed)
  const plan: ConversionCase[] = []
  const cases = [...allCases()]
  const missing = new Set(cases.flatMap(pairsOf))
  for (const large of [false, true]) {
    const group = cases.filter(({ size }) => (size === 'large') === large)
    for (;;) {
      let best: ConversionCase | undefined
      let most = 0
      const start = whole(random, 0, group.length - 1)
      for (let i = 0; i < group.length; i++) {
        const item = group[(start + i) % group.length]
        if (!item) continue
        const count = pairsOf(item).filter((pair) => missing.has(pair)).length
        if (count > most) [best, most] = [item, count]
      }
      if (!best) break
      plan.push(best)
      for (const pair of pairsOf(best)) missing.delete(pair)
    }
  }
  return plan
}

/** Read the committed list. It fails when a value is not one of the dimensions. */
export function parseCases(text: string): readonly ConversionCase[] {
  const rows: unknown = JSON.parse(text)
  if (!Array.isArray(rows)) throw Error('The conversions must be a list')
  const known = new Map([...allCases()].map((item) => [names.map((n) => item[n]).join(), item]))
  return rows.map((row: unknown) => {
    const item = Array.isArray(row) ? known.get(row.join()) : undefined
    if (!item) throw Error(`This conversion is not possible: ${JSON.stringify(row)}`)
    return item
  })
}

export const caseRow = (item: ConversionCase) => names.map((name) => item[name])
export const caseName = (item: ConversionCase) => {
  const { type, channels, size, layout, extra, output } = item
  return `${type} x ${channels}, ${size}, ${layout}${extra === 'none' ? '' : `, ${extra}`} to ${output}`
}
