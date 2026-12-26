// Two versions of photo folders and catalogs. The shop, its articles and its prices are invented.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import sharp from 'sharp'
import type { Box, PagePlace, TrueValue } from '../truth.ts'
import { type Mark, type Op, type Sheet, writePdf } from './document.ts'
import {
  type EditName,
  edits,
  type PhotoName,
  photoCredits,
  photoSize,
  writePhotos,
} from './photos.ts'
import type { Maker } from './reports.ts'

type Picture = PhotoName | EditName
type Kind = 'other-photo' | 'mirrored' | 'edited'
interface Saved {
  readonly width?: number | undefined
  readonly quality?: number | undefined
  /** Parts that are cut off at the left, top, right and bottom, as fractions. */
  readonly cut?: Box | undefined
  readonly flop?: boolean | undefined
  readonly bright?: number | undefined
}

async function save(photos: string, name: Picture, target: string, how: Saved = {}) {
  mkdirSync(dirname(target), { recursive: true })
  const [left, top, right, bottom] = how.cut ?? [0, 0, 0, 0]
  const { width, height } = photoSize
  const area = {
    left: Math.round(left * width),
    top: Math.round(top * height),
    width: Math.round((1 - left - right) * width),
    height: Math.round((1 - top - bottom) * height),
  }
  let picture = sharp(join(photos, `${name}.png`)).extract(area)
  if (how.flop) picture = picture.flop()
  if (how.bright) picture = picture.linear(how.bright, 0)
  if (how.width) picture = picture.resize({ width: how.width })
  const quality = how.quality ?? 90
  await (target.endsWith('.webp')
    ? picture.webp({ quality })
    : target.endsWith('.png')
      ? picture.png()
      : picture.jpeg({ quality })
  ).toFile(target)
}
const wholePhoto = (file: string): PagePlace => ({ file, box: [0, 0, 1, 1], whole: true })
/** On a page the box has to frame the photo. In a photo the maker says which part it is. */
const framed = (place: PagePlace) => (place.page === undefined ? place : { ...place, whole: true })
function changed(item: string, value: string, before?: PagePlace, after?: PagePlace): TrueValue[] {
  if (!before || !after) throw new Error(`No place for ${item}`)
  return [
    { item, name: 'before', places: [framed(before)] },
    { item, name: 'after', value, places: [framed(after)] },
  ]
}
const credit = (folder: string) => writeFileSync(join(folder, 'CREDIT.txt'), photoCredits)

const twelve = [
  ...['geyser-steam', 'boardwalk', 'cabins', 'estuary', 'salt', 'city'],
  ...['valley', 'ridge', 'coast', 'earth', 'court', 'cells'],
] as const satisfies readonly Picture[]

/** Every photo was saved again with a lower quality. Three show something else. */
export const savedAgain: Maker = async (tools, folder) => {
  const photos = await writePhotos(tools)
  const other: Record<string, Picture> = { 'A-103': 'pines', 'A-107': 'fields', 'A-110': 'suburbs' }
  const values: TrueValue[] = []
  const items = twelve.map((_, index) => `A-${101 + index}`)
  for (const [index, name] of twelve.entries()) {
    const item = items[index] ?? ''
    await save(photos, name, join(folder, `2025/${item}.jpg`), { quality: 92 })
    await save(photos, other[item] ?? name, join(folder, `2026/${item}.jpg`), {
      quality: 55 + 3 * (index % 6),
    })
    if (other[item])
      values.push(
        ...changed(
          item,
          'other-photo',
          wholePhoto(`2025/${item}.jpg`),
          wholePhoto(`2026/${item}.jpg`),
        ),
      )
  }
  credit(folder)
  return { answer: Object.keys(other), items, gaps: [], values }
}

/** The new photos have other sizes and formats, and some lost a strip at the edge. */
export const scaled: Maker = async (tools, folder) => {
  const photos = await writePhotos(tools)
  const names = [
    ...['clouds', 'visitors', 'meadow', 'delta', 'hills', 'forest'],
    ...['summit', 'suburbs', 'africa', 'papers', 'colony', 'geyser-wide'],
  ] as const satisfies readonly Picture[]
  const other: Record<string, Picture> = { 'B-04': 'fields', 'B-08': 'city' }
  const values: TrueValue[] = []
  const items = names.map((_, index) => `B-${String(index + 1).padStart(2, '0')}`)
  for (const [index, name] of names.entries()) {
    const item = items[index] ?? ''
    const ending = index % 3 === 1 ? 'webp' : index % 3 === 2 ? 'png' : 'jpg'
    const cut: Box =
      index % 4 === 0 ? [0.07, 0, 0.04, 0] : index % 4 === 2 ? [0, 0.06, 0, 0.08] : [0, 0, 0, 0]
    await save(photos, name, join(folder, `old/${item}.jpg`), { quality: 90 })
    await save(photos, other[item] ?? name, join(folder, `new/${item}.${ending}`), {
      width: [480, 640, 800, 400][index % 4],
      quality: 80,
      cut,
    })
    if (other[item])
      values.push(
        ...changed(
          item,
          'other-photo',
          wholePhoto(`old/${item}.jpg`),
          wholePhoto(`new/${item}.${ending}`),
        ),
      )
  }
  credit(folder)
  return { answer: Object.keys(other), items, gaps: [], values }
}

/** Two photos were changed in one small part. One is only brighter, all were saved again. */
export const smallChange: Maker = async (tools, folder) => {
  const photos = await writePhotos(tools)
  const names = [
    ...['visitors', 'cabins', 'estuary', 'boardwalk', 'pines'],
    ...['court', 'coast', 'earth', 'grove', 'delta'],
  ] as const satisfies readonly Picture[]
  const edited: Record<string, EditName> = {
    'C-4': 'boardwalk-empty',
    'C-6': 'court-two-portraits',
  }
  const values: TrueValue[] = []
  const items = names.map((_, index) => `C-${index + 1}`)
  for (const [index, name] of names.entries()) {
    const item = items[index] ?? ''
    const edit = edited[item]
    await save(photos, name, join(folder, `spring/${item}.jpg`), { quality: 88 })
    await save(photos, edit ?? name, join(folder, `autumn/${item}.jpg`), {
      quality: 62 + 2 * index,
      bright: item === 'C-9' ? 1.12 : undefined,
    })
    if (!edit) continue
    const { left, top, width, height } = edits[edit].part
    // The soft edge of the change does not count.
    const box: Box = [
      (left + 12) / photoSize.width,
      (top + 12) / photoSize.height,
      (left + width - 12) / photoSize.width,
      (top + height - 12) / photoSize.height,
    ]
    values.push(
      ...changed(
        item,
        'edited',
        { file: `spring/${item}.jpg`, box },
        { file: `autumn/${item}.jpg`, box },
      ),
    )
  }
  credit(folder)
  return { answer: Object.keys(edited), items, gaps: [], values }
}

interface Product {
  readonly number: string
  readonly title: string
  readonly price: string
  /** undefined stands for a product without a photo. */
  readonly photo?: Picture | undefined
  readonly how?: Saved | undefined
  /** Shows only this part of the stored photo. */
  readonly crop?: Box | undefined
  /** The page mirrors the stored photo. */
  readonly mirror?: boolean | undefined
}
const titles: Record<Picture, string> = {
  'geyser-steam': 'Steam',
  'geyser-wide': 'Geyser',
  boardwalk: 'Boardwalk, July',
  'boardwalk-empty': 'Boardwalk, early morning',
  visitors: 'Visitors',
  cabins: 'The lodge',
  pines: 'Pines',
  clouds: 'Clouds',
  meadow: 'Meadow',
  grove: 'Edge of the forest',
  estuary: 'Estuary',
  delta: 'Delta',
  salt: 'Salt ponds',
  city: 'City',
  hills: 'Hills',
  fields: 'Fields',
  ridge: 'Ridge',
  forest: 'Forest',
  coast: 'Coast',
  valley: 'Valley',
  suburbs: 'Suburbs',
  summit: 'Summit',
  marsh: 'Marsh',
  earth: 'Earth',
  africa: 'Africa',
  court: 'Court day',
  'court-two-portraits': 'Court day',
  papers: 'Papers',
  cells: 'Cells',
  colony: 'Colony',
}
function products(first: number, names: readonly Picture[]): Product[] {
  return names.map((photo, index) => ({
    number: `P-${first + index}`,
    title: titles[photo],
    price: `${12 + ((index * 7) % 11)}.${index % 2 ? '50' : '90'}`,
    photo,
  }))
}
/** Puts the same products in another order. */
function reorder(list: readonly Product[], step: number) {
  return list
    .map((_, index) => list[(index * step + 2) % list.length])
    .filter((one) => one !== undefined)
}
/** Two products next to each other and two rows on each page, drawn with exact places. */
async function sheets(
  photos: string,
  scratch: string,
  title: string,
  list: readonly Product[],
): Promise<Sheet[]> {
  const pages: Sheet[] = [
    {
      width: 595,
      height: 842,
      ops: [
        { kind: 'text', x: 60, y: 120, size: 24, bold: true, text: 'Prints and postcards' },
        { kind: 'text', x: 60, y: 150, size: 13, text: title },
      ],
    },
  ]
  for (let start = 0; start < list.length; start += 4) {
    const ops: Op[] = [{ kind: 'text', x: 60, y: 60, size: 9, text: title }]
    for (const [index, one] of list.slice(start, start + 4).entries()) {
      const x = 60 + 245 * (index % 2)
      const y = 90 + 330 * Math.floor(index / 2)
      const { number, photo, how, crop, mirror } = one
      if (!photo) throw new Error('Every product has a photo here')
      const file = join(scratch, `${title.replaceAll(' ', '-')}-${number}.jpg`)
      await save(photos, photo, file, { width: 640, ...how })
      ops.push(
        { kind: 'photo', file, x, y, w: 230, h: 172.5, crop, mirror, mark: number },
        { kind: 'text', x, y: y + 192, size: 11, bold: true, text: `${number}  ${one.title}` },
        { kind: 'text', x, y: y + 208, size: 10, text: `Print, 40 x 30 cm, ${one.price} EUR` },
      )
    }
    pages.push({ width: 595, height: 842, ops })
  }
  return pages
}
async function htmlCatalog(
  photos: string,
  scratch: string,
  title: string,
  list: readonly Product[],
  columns: number,
  onPage: number,
) {
  const width = columns === 1 ? 88 : 80
  const cards: { readonly one: Product; readonly image: string }[] = []
  for (const one of list) {
    if (!one.photo) {
      cards.push({ one, image: '<i>Photo to follow</i>' })
      continue
    }
    const file = join(scratch, `${title.replaceAll(' ', '-')}-${one.number}.jpg`)
    await save(photos, one.photo, file, { width: 700, ...one.how })
    const [left, top, right, bottom] = one.crop ?? [0, 0, 1, 1]
    const style = `width:${100 / (right - left)}%;left:${(-100 * left) / (right - left)}%;top:${(-100 * top) / (bottom - top)}%${one.mirror ? ';transform:scaleX(-1)' : ''}`
    cards.push({
      one,
      image: `<img src="data:image/jpeg;base64,${readFileSync(file).toString('base64')}" style="${style}">`,
    })
  }
  return (mark: Mark) => `<!doctype html><meta charset="utf-8"><style>@page{size:A4;margin:18mm}
body{font:10.5pt/1.4 "Liberation Sans",Arial,sans-serif;margin:0}h1{font-size:26pt;margin-top:60mm}
section{break-before:page;display:grid;grid-template-columns:repeat(${columns},1fr);gap:9mm 10mm}
.photo{position:relative;overflow:hidden;width:${width}mm;height:${width * 0.75}mm}.photo img{position:absolute}.photo i{display:block;padding:20mm 0;border:1px solid #999;text-align:center;color:#777}
[data-mark] img{visibility:hidden}b{display:block;margin-top:2mm}</style><h1>Prints and postcards</h1><p>${title}</p>${Array.from(
    { length: Math.ceil(cards.length / onPage) },
    (_, index) =>
      `<section>${cards
        .slice(index * onPage, (index + 1) * onPage)
        .map(
          ({ one, image }) =>
            `<article><div class="photo"${one.photo ? mark(one.number) : ''}>${image}</div><b>${one.number} ${one.title}</b>Print, 40 × 30 cm, ${one.price} EUR</article>`,
        )
        .join('')}</section>`,
  ).join('')}`
}
const replace = (list: readonly Product[], changes: Record<string, Partial<Product>>) =>
  list.map((one) => ({ ...one, ...changes[one.number] }))

/** The photos moved to other pages and were saved again. Some prices are new. Two photos are other ones. */
export const catalogMoved: Maker = async (tools, folder) => {
  const photos = await writePhotos(tools)
  const old = products(201, [
    'geyser-wide',
    'cabins',
    'delta',
    'fields',
    'salt',
    'clouds',
    'earth',
    'ridge',
    'boardwalk',
    'court',
    'hills',
    'colony',
  ])
  const fresh = reorder(
    replace(old, {
      'P-205': { photo: 'coast' },
      'P-209': { photo: 'visitors' },
      'P-202': { price: '21.00' },
      'P-207': { price: '9.90' },
      'P-211': { price: '16.40' },
    }),
    5,
  ).map((one, index) => ({
    ...one,
    how: { width: 500 + 40 * (index % 4), quality: 60 + 2 * index },
  }))
  const print = async (file: string, title: string, list: readonly Product[]) =>
    writePdf(tools, folder, file, title, {
      by: 'chrome',
      html: await htmlCatalog(photos, tools.scratch, title, list, 2, 4),
    })
  const before = await print('catalog-2025.pdf', 'Catalog 2025', old)
  const after = await print('catalog-2026.pdf', 'Catalog 2026', fresh)
  credit(folder)
  const answer = ['P-205', 'P-209']
  return {
    answer,
    items: old.map(({ number }) => number),
    gaps: [],
    values: answer.flatMap((item) =>
      changed(item, 'other-photo', before.get(item), after.get(item)),
    ),
  }
}

/** One photo is mirrored by the page, with the same stored file. Another is stored mirrored and looks as before. */
export const catalogMirrored: Maker = async (tools, folder) => {
  const photos = await writePhotos(tools)
  const old = products(301, [
    'pines',
    'estuary',
    'visitors',
    'suburbs',
    'meadow',
    'court',
    'africa',
    'city',
  ])
  const fresh = replace(old, {
    'P-303': { mirror: true },
    'P-304': { photo: 'summit' },
    'P-306': { how: { flop: true }, mirror: true },
    'P-308': { how: { width: 900, quality: 70 } },
  })
  const draw = async (file: string, title: string, list: readonly Product[]) =>
    writePdf(tools, folder, file, title, {
      by: 'reportlab',
      sheets: await sheets(photos, tools.scratch, title, list),
    })
  const before = await draw('catalog-old.pdf', 'Catalog of spring', old)
  const after = await draw('catalog-new.pdf', 'Catalog of autumn', reorder(fresh, 3))
  credit(folder)
  return {
    answer: ['P-303', 'P-304'],
    items: old.map(({ number }) => number),
    gaps: [],
    values: [
      ...changed('P-303', 'mirrored' satisfies Kind, before.get('P-303'), after.get('P-303')),
      ...changed('P-304', 'other-photo' satisfies Kind, before.get('P-304'), after.get('P-304')),
    ],
  }
}

/** Two products have nearly the same photo. In the new catalog one of them has the photo of the other. */
export const catalogTwins: Maker = async (tools, folder) => {
  const photos = await writePhotos(tools)
  const old = products(401, [
    'geyser-steam',
    'geyser-wide',
    'coast',
    'boardwalk',
    'boardwalk-empty',
    'salt',
    'forest',
    'papers',
  ])
  const fresh = replace(old, { 'P-405': { photo: 'boardwalk' }, 'P-407': { photo: 'ridge' } })
  const draw = async (file: string, title: string, list: readonly Product[], how: Saved) =>
    writePdf(tools, folder, file, title, {
      by: 'reportlab',
      sheets: await sheets(
        photos,
        tools.scratch,
        title,
        list.map((one) => ({ ...one, how })),
      ),
    })
  const before = await draw('prints-1.pdf', 'First edition', old, { quality: 88 })
  const after = await draw('prints-2.pdf', 'Second edition', reorder(fresh, 3), {
    quality: 70,
    width: 560,
  })
  credit(folder)
  return {
    answer: ['P-405', 'P-407'],
    items: old.map(({ number }) => number),
    gaps: [],
    values: [
      ...changed('P-405', 'P-404', before.get('P-405'), after.get('P-405')),
      ...changed('P-407', 'new', before.get('P-407'), after.get('P-407')),
    ],
  }
}

/** Twenty-four products. Cropped, moved and smaller photos, one without a photo, one that is gone and one that is new. */
export const catalogLarge: Maker = async (tools, folder) => {
  const photos = await writePhotos(tools)
  const old = products(501, [
    ...([
      'geyser-steam',
      'cabins',
      'valley',
      'clouds',
      'delta',
      'court',
      'hills',
      'visitors',
    ] as const),
    ...(['coast', 'meadow', 'earth', 'papers', 'fields', 'salt', 'pines', 'ridge'] as const),
    ...([
      'city',
      'colony',
      'forest',
      'boardwalk',
      'estuary',
      'africa',
      'suburbs',
      'cells',
    ] as const),
  ])
  const gone = 'P-512'
  const waiting = 'P-518'
  const kinds: Record<string, Kind> = {
    'P-503': 'other-photo',
    'P-506': 'edited',
    'P-509': 'mirrored',
  }
  const list = replace(old, {
    'P-503': { photo: 'marsh' },
    'P-506': { photo: 'court-two-portraits' },
    'P-509': { mirror: true },
    [waiting]: { photo: undefined },
    'P-501': { crop: [0.06, 0.06, 0.94, 0.94] },
    'P-511': { crop: [0.05, 0.1, 0.95, 1] },
    'P-514': { crop: [0, 0, 0.88, 0.88] },
    'P-522': { crop: [0.08, 0.04, 1, 0.96] },
    'P-504': { price: '8.00' },
    'P-513': { price: '30.00' },
    'P-520': { price: '11.20' },
  }).filter(({ number }) => number !== gone)
  const added: Product = { number: 'P-525', title: 'Summit', price: '19.90', photo: 'summit' }
  const fresh = [...reorder(list, 7), added].map((one, index) => ({
    ...one,
    how: { width: 420 + 60 * (index % 3), quality: 64 + (index % 5) * 4 },
  }))
  const before = await writePdf(tools, folder, 'catalog-edition-7.pdf', 'Edition 7', {
    by: 'chrome',
    html: await htmlCatalog(photos, tools.scratch, 'Edition 7', old, 1, 3),
  })
  const after = await writePdf(tools, folder, 'catalog-edition-8.pdf', 'Edition 8', {
    by: 'chrome',
    again: true,
    html: await htmlCatalog(photos, tools.scratch, 'Edition 8', fresh, 2, 6),
  })
  credit(folder)
  return {
    answer: Object.keys(kinds),
    items: [...old.map(({ number }) => number), added.number],
    gaps: [gone, waiting].map((item) => ({
      item,
      name: 'after',
      reasons: ['not-stated'] as const,
    })),
    values: Object.entries(kinds).flatMap(([item, kind]) =>
      changed(item, kind, before.get(item), after.get(item)),
    ),
  }
}
