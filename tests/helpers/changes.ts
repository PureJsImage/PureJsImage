import sharp from 'sharp'
import { objects, streamObject } from './pdf.ts'

const [width, height] = [288, 216]

/** A made-up picture with shapes of many sizes. Each seed gives another one. */
export function scene(seed: number) {
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const shapes = Array.from({ length: 40 }, () => {
    const [x, y, size] = [random() * width, random() * height, 6 + 40 * random() ** 2]
    const color = `rgb(${[random(), random(), random()].map((v) => Math.round(30 + 190 * v))})`
    return random() < 0.5
      ? `<circle cx="${x}" cy="${y}" r="${size / 2}" fill="${color}"/>`
      : `<rect x="${x}" y="${y}" width="${size}" height="${0.7 * size}" fill="${color}"/>`
  })
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <linearGradient id="g" x2="1" y2="1"><stop stop-color="rgb(${Math.round(90 + 90 * random())},120,150)"/>
    <stop offset="1" stop-color="rgb(170,${Math.round(90 + 90 * random())},110)"/></linearGradient>
    <rect width="100%" height="100%" fill="url(#g)"/>${shapes.join('')}</svg>`
  return sharp(Buffer.from(svg)).removeAlpha()
}

/** The picture with a white sign at 200, 90 that has a word on it. */
export async function signed(seed: number, word: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="60" height="30"><rect width="60" height="30"
    fill="#fff"/><text x="6" y="22" font-size="20" font-family="sans-serif">${word}</text></svg>`
  const composed = await scene(seed)
    .composite([{ input: Buffer.from(svg), left: 200, top: 90 }])
    .png()
    .toBuffer()
  return sharp(composed)
}

interface PaperPage {
  /** PDF operators that are drawn below the words. */
  readonly shapes?: string
  /** Left, distance from the top and the words. */
  readonly lines: readonly (readonly [number, number, string])[]
  /** Encoded JPEG files with the place of the left lower corner from the top. */
  readonly pictures?: readonly (readonly [number, number, Buffer])[]
}

/** A PDF as wide as a letter, with words in one font and pictures 180 by 135 points large. */
export function paper(
  pages: readonly PaperPage[],
  tall = 792,
  face = 'Helvetica',
  encoding = '/WinAnsiEncoding',
) {
  const items: string[] = ['<</Type/Catalog/Pages 2 0 R>>', '']
  const add = (item: string) => `${items.push(item)} 0 R`
  const font = add(`<</Type/Font/Subtype/Type1/BaseFont/${face}/Encoding${encoding}>>`)
  const kids = pages.map(({ lines, pictures = [], shapes = '' }) => {
    const names = pictures.map(([, , data]) =>
      add(
        streamObject(
          `/Subtype/Image /Width ${width} /Height ${height} /BitsPerComponent 8 /ColorSpace/DeviceRGB /Filter/DCTDecode`,
          data.toString('latin1'),
        ),
      ),
    )
    const code = [
      shapes,
      ...lines.map(([x, y, text]) => `BT /F 11 Tf ${x} ${tall - y} Td (${text}) Tj ET`),
      ...pictures.map(([x, y], i) => `q 180 0 0 135 ${x} ${tall - y} cm /P${i} Do Q`),
    ]
    const contents = add(streamObject('', code.join('\n')))
    const shown = names.map((name, i) => `/P${i} ${name}`).join(' ')
    return add(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 ${tall}]/Contents ${contents}/Resources<</Font<</F ${font}>>/XObject<<${shown}>>>>>>`,
    )
  })
  items[1] = `<</Type/Pages/Count ${kids.length}/Kids[${kids.join(' ')}]>>`
  return objects(items)
}
