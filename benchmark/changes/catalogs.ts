// Pairs of catalogs. Products go to other pages, and some get a new price, note or photo.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { boxOf, gone, png, rawOf } from './edit.ts'
import { type Half, pool } from './pool.ts'
import type { Random } from './random.ts'
import type { TrueCatalog, TrueItem } from './truth.ts'
import { fromHtml, runPython, throughGhostscript } from './write.ts'

const forms = ['under', 'beside', 'left', 'over', 'top'] as const
type Form = (typeof forms)[number]
const writers = [
  ['reportlab', 'chrome'],
  ['chrome', 'reportlab'],
  ['reportlab', 'chrome and ghostscript'],
  ['chrome', 'chrome'],
  ['reportlab and ghostscript', 'reportlab'],
] as const
type Writer = (typeof writers)[number][number]

interface Product {
  readonly code?: string
  readonly price: string
  readonly notes: readonly string[]
  /** The photo without loss. */
  readonly photo: string
}
interface Style {
  readonly form: Form
  readonly perPage: number
  readonly columns: number
  /** The price stands before the code. */
  readonly priceFirst: boolean
  readonly title: string
  /** The heading of each page. */
  readonly sections: readonly string[]
  /** The most letters in a line. */
  readonly wrap: number
  readonly size: number
  readonly face: 'Helvetica' | 'Times-Roman'
  /** The next product follows closely, with less than a line between them. */
  readonly tight: boolean
}

const kinds = ['Salt', 'Paper', 'Copper', 'Linen', 'Oak', 'Glass', 'Stone', 'Wool', 'Brass', 'Clay']
const things = [
  'lamp',
  'bowl',
  'chair',
  'vase',
  'clock',
  'shelf',
  'mirror',
  'basket',
  'tray',
  'stool',
]
const looks = ['large', 'small', 'low', 'tall', 'round', 'blue', 'grey', 'light']

const headings = [
  'Kitchen',
  'Living room',
  'Bath',
  'Garden',
  'Office',
  'Hall',
  'Bedroom',
  'Cellar',
].flatMap((room) => ['', ' news', ' classics', ' for guests'].map((more) => `${room}${more}`))

/** Each catalog names its products in one way. */
function codes(random: Random, count: number) {
  const start = random.whole(1200, 6800)
  const cm = () => random.pick([10, 15, 20, 25, 30, 40, 60])
  const names = random
    .shuffle(
      kinds.flatMap((kind) =>
        things.flatMap((thing) => looks.map((look) => `${kind} ${thing} ${look}`)),
      ),
    )
    .slice(0, count)
  const numbers = random.shuffle(Array.from({ length: 4 * count }, (_, i) => start + 7 * i))
  const make = random.pick([
    (i: number) => `P-${numbers[i]} / ${cm()} cm`,
    (i: number) => `${numbers[i]}`,
    (i: number) => `Art. no. ${numbers[i]}-${random.whole(100, 999)}`,
    (i: number) => names[i] ?? '',
    (i: number) => `LX${numbers[i]}B ${random.pick(things)}`,
    (i: number) => `${names[i]}, ${cm()} x ${cm()} cm`,
  ])
  return Array.from({ length: count }, (_, i) => make(i))
}

const money = (random: Random, form: number) => {
  const value = random.between(4, 190).toFixed(2)
  return (
    [`USD ${value}`, `€ ${value.replace('.', ',')}`, value, `Price: ${value} EUR`][form] ?? value
  )
}
const note = (random: Random, form: number) =>
  [
    `* Ships in ${random.whole(2, 9)} days.`,
    `Made in ${random.whole(2012, 2024)}`,
    random.pick(['In stock', 'On order', 'Last pieces', 'Sold out']),
  ][form] ?? ''

/** The lines of a product from top to bottom, and how many of them stand above the photo. */
function linesOf({ code, price, notes }: Product, { form, priceFirst }: Style) {
  const head = code === undefined ? [] : [code]
  const lines =
    priceFirst && form !== 'over' ? [price, ...head, ...notes] : [...head, price, ...notes]
  return { lines, above: form === 'top' ? lines.length : form === 'over' ? head.length : 0 }
}
/** The same lines as they are printed. */
function printed(product: Product, style: Style) {
  const { lines, above } = linesOf(product, style)
  const cut = (line: string) => {
    const parts = ['']
    for (const word of line.split(' ')) {
      const longer = `${parts.at(-1)} ${word}`.trim()
      if (longer.length > style.wrap && parts.at(-1)) parts.push(word)
      else parts[parts.length - 1] = longer
    }
    return parts
  }
  const first = lines.slice(0, above).flatMap(cut)
  return { lines: [...first, ...lines.slice(above).flatMap(cut)], above: first.length }
}

const escaped = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
const paged = (products: readonly Product[], count: number) =>
  Array.from({ length: Math.ceil(products.length / count) }, (_, i) =>
    products.slice(i * count, (i + 1) * count),
  )
const [wide, high] = [595, 842]

/** The photo and the text of one cell. */
function room({ perPage, columns, form, size, tight }: Style, most: number) {
  const rows = Math.ceil(perPage / columns)
  const cell = { width: (wide - 100) / columns, height: (high - 140) / rows }
  const side = form === 'beside' || form === 'left'
  const text = side ? 0 : most * size * 1.35 + 12
  const width = Math.min(
    side ? cell.width * 0.45 : cell.width - 16,
    (cell.height - text - 22) * (4 / 3),
    300,
  )
  const photo = { width, height: width * 0.75 }
  const height = Math.max(side ? most * size * 1.35 : 0, photo.height + text) + 0.7 * size
  return { cell: tight ? { ...cell, height: Math.min(cell.height, height) } : cell, photo }
}

type Placed = readonly [number, number, number, number, string]
function placed(products: readonly Product[], style: Style, files: ReadonlyMap<Product, string>) {
  const { form, columns, perPage, size } = style
  const step = size * 1.35
  const most = Math.max(...products.map((product) => printed(product, style).lines.length))
  const { cell, photo } = room(style, most)
  return paged(products, perPage).map((own, page) => {
    const photos: Placed[] = []
    const texts: [number, number, number, string][] = [
      [50, 40, 9, style.title],
      [wide - 90, high - 30, 9, `${page + 1}`],
      [50, 62, size + 3, style.sections[page] ?? ''],
    ]
    for (const [i, product] of own.entries()) {
      const { lines, above } = printed(product, style)
      const left = 50 + (i % columns) * cell.width
      const top = 78 + Math.floor(i / columns) * cell.height
      const x = form === 'left' ? left + cell.width * 0.5 : left
      const y = top + (above ? above * step + 4 : 0)
      photos.push([x, y, photo.width, photo.height, files.get(product) ?? ''])
      const textLeft = form === 'beside' ? left + photo.width + 12 : left
      for (const [n, line] of lines.entries()) {
        const base =
          n < above
            ? top + (n + 0.8) * step
            : form === 'beside' || form === 'left'
              ? top + (n + 1) * step
              : y + photo.height + 4 + (n - above + 0.8) * step
        texts.push([textLeft, base, size, line])
      }
    }
    return { photos, texts }
  })
}

function page(products: readonly Product[], style: Style, files: ReadonlyMap<Product, string>) {
  const { form, columns, perPage, size, face } = style
  const most = Math.max(...products.map((product) => printed(product, style).lines.length))
  const { cell, photo } = room(style, most)
  const p = (line: string) => `<p>${escaped(line)}</p>`
  const cells = (own: readonly Product[]) =>
    own.map((product) => {
      const { lines, above } = printed(product, style)
      const image = `<img src="${files.get(product)}" style="width:${photo.width}pt;height:${photo.height}pt">`
      const text = `<div>${lines.slice(above).map(p).join('')}</div>`
      const row = form === 'beside' ? image + text : form === 'left' ? text + image : ''
      return row
        ? `<article class="row">${row}</article>`
        : `<article>${lines.slice(0, above).map(p).join('')}${image}${text}</article>`
    })
  const pages = paged(products, perPage).map(
    (own, i) =>
      `<section><header>${escaped(style.title)}</header><h2>${escaped(style.sections[i] ?? '')}</h2><main>${cells(own).join('')}</main><footer>${i + 1}</footer></section>`,
  )
  const family = face === 'Helvetica' ? 'Liberation Sans' : 'Liberation Serif'
  return `<!doctype html><meta charset="utf-8"><style>@page{size:${wide}pt ${high}pt;margin:0}*{margin:0;padding:0}
body{font:${size}pt/1.35 "${family}"}section{position:relative;box-sizing:border-box;height:${high - 1}pt;padding:30pt 50pt 0;break-after:page;overflow:hidden}
header{font-size:9pt}footer{position:absolute;right:80pt;bottom:20pt;font-size:9pt}h2{font-size:${size + 3}pt;font-weight:400;margin:4pt 0}
main{display:grid;grid-template-columns:repeat(${columns},1fr)}article{height:${cell.height}pt}.row{display:flex;gap:12pt}img{display:block;margin:2pt 0}</style>${pages.join('')}`
}

async function write(
  by: Writer,
  products: readonly Product[],
  style: Style,
  files: ReadonlyMap<Product, string>,
  out: string,
  scratch: string,
) {
  const [program, second] = by.split(' and ')
  const first = second ? join(scratch, 'first.pdf') : out
  if (program === 'chrome') await fromHtml(page(products, style, files), first)
  else
    runPython(
      {
        by: 'catalog',
        out: first,
        doc: { size: [wide, high], face: style.face, pages: placed(products, style, files) },
      },
      scratch,
    )
  if (second) throughGhostscript(first, out)
}

/** `share` of the products have a name. In a tight catalog they stand close to each other. */
export async function makeCatalogs(
  random: Random,
  folder: string,
  name: string,
  half: Half,
  index: number,
  share: number,
  tight = false,
): Promise<TrueCatalog> {
  const scratch = mkdtempSync(join(tmpdir(), 'c-'))
  try {
    const perPage = random.pick([1, 2, 2, 3, 4, 4, 6])
    const columns =
      perPage === 1
        ? 1
        : perPage === 2
          ? random.whole(1, 2)
          : perPage === 3
            ? random.pick([1, 3])
            : perPage === 4
              ? 2
              : random.whole(2, 3)
    const form = columns === 3 ? random.pick(['under', 'over', 'top'] as const) : random.pick(forms)
    const count =
      Math.min(48, perPage * random.whole(6, 14)) - random.whole(0, Math.min(2, perPage - 1))
    const [priceForm, noteForm, more] = [random.whole(0, 3), random.whole(0, 2), random.whole(0, 2)]
    const style: Style = {
      form,
      perPage,
      columns,
      priceFirst: share === 1 && random.chance(0.25),
      title: `Home collection ${random.whole(2020, 2025)}`,
      sections: [],
      wrap: 99,
      size: random.pick([9, 10, 11]),
      face: random.pick(['Helvetica', 'Times-Roman']),
      tight,
    }
    const sources = random.shuffle(pool('photos', half))
    const next = async () => {
      const source = sources.pop()
      if (!source) throw new Error('Not enough photos')
      const file = join(scratch, `photo-${sources.length}.png`)
      await sharp(source).resize({ width: 640, height: 480, fit: 'cover' }).png().toFile(file)
      return file
    }
    const extra = random.whole(0, 3)
    const names = codes(random, count + extra)
    const product = async (i: number): Promise<Product> => ({
      ...(random.next() < share ? { code: names[i] ?? '' } : {}),
      price: money(random, priceForm),
      notes: [
        ...(random.chance(0.85) ? [note(random, noteForm)] : []),
        ...(more === 0 && noteForm !== 2 ? [note(random, 2)] : []),
      ],
      photo: await next(),
    })
    const old: Product[] = []
    for (let i = 0; i < count; i++) {
      const one = await product(i)
      // Some products share their photo with one that comes before.
      const twin = i > 3 && random.chance(0.12) ? random.pick(old) : undefined
      old.push(twin ? { ...one, photo: twin.photo } : one)
    }
    const after = new Map<Product, Product>()
    const how = new Map<Product, TrueItem['photo']>()
    const left = random.shuffle(old)
    for (const one of left.splice(0, random.whole(0, 3))) after.delete(one)
    const kept = random.shuffle(left)
    for (const one of kept) {
      const price = random.chance(0.16) ? money(random, priceForm) : one.price
      const notes = one.notes.map((text, i) =>
        random.chance(0.12) ? note(random, i || noteForm === 2 ? 2 : noteForm) : text,
      )
      after.set(one, { ...one, price, notes })
    }
    const set = (one: Product, photo: string, kind: TrueItem['photo']) => {
      const now = after.get(one)
      if (now) after.set(one, { ...now, photo })
      how.set(one, kind)
    }
    const spare = [...kept]
    for (let n = Math.round(0.08 * count); n > 0; n--) {
      const one = spare.pop()
      if (one) set(one, await next(), 'other')
    }
    for (let n = random.whole(0, 2); n > 0; n--) {
      const [one, two] = [spare.pop(), spare.pop()]
      if (!one || !two || one.photo === two.photo) continue
      set(one, two.photo, 'other')
      set(two, one.photo, 'other')
    }
    for (let n = random.whole(0, 2); n > 0; n--) {
      const one = spare.pop()
      if (!one) continue
      const raw = await rawOf(sharp(one.photo))
      for (let tries = 0; tries < 60; tries++) {
        const edit = await gone(random, raw)
        const box = edit && boxOf(edit.before, edit.after, 60)
        if (!edit || !box || box[2] * box[3] < 2500) continue
        const file = join(scratch, `edit-${n}-${tries}.png`)
        await png(edit.after).png().toFile(file)
        set(one, file, 'edited')
        break
      }
    }
    // The new edition keeps the order, moves some products or sorts all of them in another way.
    const order = index % 4 === 0 ? 'same order' : index % 4 === 1 ? 'some moved' : 'other order'
    let news = old.filter((one) => after.has(one))
    if (order === 'other order') news = random.shuffle(news)
    if (order === 'some moved')
      for (let n = random.whole(1, 4); n > 0; n--) {
        const [one] = news.splice(random.whole(0, news.length - 1), 1)
        if (one) news.splice(random.whole(0, news.length), 0, one)
      }
    const added: Product[] = []
    for (let i = 0; i < extra; i++) {
      const one = await product(count + i)
      added.push(random.chance(0.3) ? { ...one, photo: random.pick(old).photo } : one)
    }
    const list = news.map((one) => after.get(one) ?? one)
    for (const one of added) list.splice(random.whole(0, list.length), 0, one)
    const saved = async (products: readonly Product[], side: string, low: number, top: number) => {
      const files = new Map<Product, string>()
      const byPhoto = new Map<string, string>()
      for (const [i, one] of products.entries()) {
        let file = byPhoto.get(one.photo)
        if (!file) {
          file = join(scratch, `${side}-${i}.jpg`)
          await sharp(one.photo)
            .resize({ width: random.whole(low, top) })
            .jpeg({ quality: random.whole(72, 90) })
            .toFile(file)
          byPhoto.set(one.photo, file)
        }
        files.set(one, file)
      }
      return files
    }
    mkdirSync(folder, { recursive: true })
    const by = writers[index % writers.length] ?? writers[0]
    const pagesOf = (products: readonly Product[]) => Math.ceil(products.length / perPage)
    const rooms = random.shuffle(headings)
    const single = random.pick(['Products', 'All items', 'Our range'])
    const each = pagesOf(old) === pagesOf(list) && random.chance(0.5)
    const sections = Array.from({ length: 60 }, (_, i) => (each ? rooms[i] : single) ?? single)
    // One of the writers can break a long name into two lines.
    const wraps = random.pick([
      [99, 99],
      [99, 99],
      [99, 99],
      [99, 16],
      [16, 99],
      [22, 14],
    ])
    const styles = wraps.map((wrap) => ({ ...style, sections, wrap }))
    const [one = style, two = style] = styles
    const files = [await saved(old, 'old', 480, 640), await saved(list, 'new', 360, 560)]
    const none = new Map<Product, string>()
    await write(by[0], old, one, files[0] ?? none, join(folder, 'old.pdf'), scratch)
    await write(by[1], list, two, files[1] ?? none, join(folder, 'new.pdf'), scratch)
    const pageOf = (at: number) => 1 + Math.floor(at / perPage)
    const uses = (photo: string) => old.filter((one) => one.photo === photo)
    const items: TrueItem[] = old.map((one, i) => {
      const now = after.get(one)
      const photo = how.get(one) ?? 'same'
      const was = photo === 'other' && now ? uses(now.photo).flatMap(({ code }) => code ?? []) : []
      return {
        ...(one.code === undefined ? {} : { code: one.code }),
        pages: { old: pageOf(i), ...(now ? { new: pageOf(list.indexOf(now)) } : {}) },
        lines: {
          old: linesOf(one, style).lines,
          ...(now ? { new: linesOf(now, style).lines } : {}),
        },
        photo,
        ...(was.length ? { was } : {}),
        shared: uses(one.photo).length > 1,
      }
    })
    for (const one of added)
      items.push({
        ...(one.code === undefined ? {} : { code: one.code }),
        pages: { new: pageOf(list.indexOf(one)) },
        lines: { new: linesOf(one, style).lines },
        photo: 'other',
        shared: uses(one.photo).length > 0,
      })
    const made = [
      order,
      form,
      `wrap ${wraps.join(' ')}`,
      each ? 'headings' : 'one heading',
      `${perPage} on a page`,
      `${columns} columns`,
    ]
    if (style.priceFirst) made.push('price first')
    return { kind: 'catalog', name, by, made, items }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
