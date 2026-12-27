import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import type { TrueValue } from '../truth.ts'
import { type Op, print, type Sheet, writePdf } from './document.ts'
import { photoCredits, writePhotos } from './photos.ts'
import type { Maker } from './reports.ts'
import { line, marked, reports, series, sheet, text } from './series.ts'

export const longList: Maker = async (tools, folder) => {
  const { draw, shuffle, code } = series(7788)
  const file = 'parts.pdf'
  const sheets: Sheet[] = [],
    items: string[] = []
  const orders = []
  for (let section = 1; section <= 6; section++) {
    const headings = shuffle(['Stock', 'Minimum', 'On order', 'Bin'])
    let carry: Op[] = []
    const families = shuffle([
      'Stud',
      'Coupling',
      'Elbow',
      'Seat',
      'Spring',
      'Seal',
      'Bolt',
      'Nut',
      'Collar',
      'Bush',
    ])
    for (let i = 0; i < 10; i++) {
      const page = sheets.length + 1
      const ops = [
        text(45, 36, `Parts register    /    Warehouse ${section}`, 16, true),
        text(505, 36, `Page ${page}`),
      ]
      const x = (column: number) => 248 + column * 82
      if (i === 0)
        ops.push(
          text(45, 70, 'Family', 11, true),
          text(139, 70, 'Code', 11, true),
          ...headings.map((label, c) => text(x(c), 70, label, 11, true)),
        )
      ops.push(...carry)
      carry = []
      for (let row = 0; row < 25; row++) {
        const y = 101 + row * 27
        const first = row % 4 === 0
        const family = families[(Math.floor(row / 4) + i) % families.length]
        if (!family) throw new Error('Missing part family')
        const part = `B-${code()}`,
          item = `${family} ${part}`
        items.push(item)
        const minimum = 10 + draw(65)
        const stock = minimum + draw(112) - 6
        const low = stock < minimum
        const split = row === 24 && i < 9 && draw(3) !== 0
        if (low) orders.push({ item, stock, minimum })
        ops.push(
          line(first ? 42 : 135, y - 17, 555, y - 17, first ? 0.8 : 0.25),
          text(139, y, part),
        )
        if (first) ops.push(text(45, y, family))
        const cells: Record<string, number> = {
          Stock: stock,
          Minimum: minimum,
          'On order': draw(90),
          Bin: 100 + draw(799),
        }
        const numbers = headings.map((label, c) =>
          text(
            x(c),
            split ? 70 : y,
            String(cells[label]),
            12,
            false,
            low && label === 'Stock' ? item : undefined,
          ),
        )
        if (split) {
          ops.push(text(248, y, 'continued on next page', 10))
          carry = [text(45, 70, 'continued', 10), ...numbers]
        } else ops.push(...numbers)
      }
      sheets.push(sheet(ops))
    }
  }
  const places = await writePdf(tools, folder, file, 'Parts register', { by: 'reportlab', sheets })
  const values: TrueValue[] = []
  for (const { item, stock, minimum } of orders) {
    const placesForStock = marked(places, item).map((place) => ({ ...place, upright: true }))
    const page = placesForStock[0]?.page
    if (!page) throw new Error(`No stock for ${item}`)
    values.push(
      { item, name: 'stock', value: stock, places: placesForStock },
      { item, name: 'minimum', value: minimum, source: { file, page }, places: [] },
    )
  }
  return { items, answer: orders.map((o) => o.item), values, gaps: [] }
}

export const newEdition: Maker = async (tools, folder) => {
  const { code, draw, shuffle } = series(398)
  const photos = await writePhotos(tools)
  writeFileSync(join(folder, 'CREDIT.txt'), photoCredits)
  // The shop sells the same print in several sizes. Replacements come from other scenes.
  const originals = shuffle([
    'court',
    'boardwalk',
    'cabins',
    'estuary',
    'salt',
    'city',
    'valley',
    'ridge',
    'coast',
    'earth',
    'pines',
    'meadow',
    'fields',
    'colony',
    'visitors',
    'grove',
    'forest',
    'suburbs',
    'delta',
    'marsh',
  ])
  const products = Array.from({ length: 80 }, (_, i) => ({
    id: `P-${code()}`,
    price: 1250 + draw(8500),
    note: 2 + draw(15),
    photo: originals[i % originals.length],
    size: 20 + 10 * Math.floor(i / 20),
  }))
  const next = shuffle(products)
  const changed = (n: number) => new Set(shuffle(products).slice(0, n))
  const prices = changed(13),
    notes = changed(11),
    pictures = changed(9)
  const items: string[] = [],
    answer: string[] = [],
    values: TrueValue[] = []
  for (const edition of ['old', 'new']) {
    const old = edition === 'old'
    const file = `${edition}.pdf`,
      name = old ? 'before' : 'after'
    const pages: Sheet[] = []
    const html: string[] = []
    for (let page = 1; page <= 40; page++) {
      const heading = `Field prints    /    ${page + (old ? 100 : 300)}`
      const ops: Op[] = [text(50, 45, heading, 18, true)]
      const blocks = [`<h1>${heading}</h1>`]
      for (let j = 0; j < 2; j++) {
        const p = (old ? products : next)[2 * (page - 1) + j]
        if (!p) throw new Error('Missing print')
        const y = 100 + 335 * j
        const price = (p.price + (!old && prices.has(p) ? 1 + draw(800) : 0)) / 100
        const note = `* Ships in ${p.note + (!old && notes.has(p) ? 1 : 0)} days.`
        const photo =
          !old && pictures.has(p)
            ? p.photo === 'earth'
              ? 'court'
              : p.photo === 'court'
                ? 'earth'
                : ['court', 'earth', 'geyser-steam'][draw(3)]
            : p.photo
        const path = join(tools.scratch, `${photo}-${edition}.jpg`)
        const jpg = await sharp(join(photos, `${photo}.png`))
          .resize(400)
          .jpeg({ quality: old ? 93 : 73 })
          .toBuffer()
        writeFileSync(path, jpg)
        const label = `${p.id}    /    ${p.size} cm`
        const money = `USD ${price.toFixed(2)}`
        ops.push(
          { kind: 'photo', file: path, x: 45, y, w: 280, h: 210 },
          text(355, y + 36, label, 15, true),
          text(355, y + 82, money),
          text(355, y + 137, note),
        )
        blocks.push(
          `<section style="top:${y}pt"><img src="data:image/jpeg;base64,${jpg.toString('base64')}"><h2>${label}</h2><p>${money}</p><p>${note}</p></section>`,
        )
        for (const [kind, set, value] of [
          ['price', prices, price],
          ['footnote', notes, note],
          ['photo', pictures, undefined],
        ] as const) {
          const item = `${p.id} ${kind}`
          if (old) items.push(item)
          if (!set.has(p)) continue
          if (old) answer.push(item)
          if (value === undefined)
            values.push({
              item,
              name,
              places: [
                { file, page, whole: true, box: [45 / 600, y / 800, 325 / 600, (y + 210) / 800] },
              ],
            })
          else values.push({ item, name, value, places: [], source: { file, page } })
        }
      }
      pages.push(sheet(ops))
      html.push(`<article>${blocks.join('')}</article>`)
    }
    const out = join(folder, file)
    if (old) reports(tools, [{ out, title: 'Field prints', sheets: pages }])
    else
      await print(
        tools.browser,
        `<!doctype html><style>
      @page{size:600pt 800pt;margin:0} body{margin:0;font:13pt "Liberation Serif"}
      article{height:800pt;position:relative;break-after:page} h1{position:absolute;left:45pt;top:12pt}
      section{position:absolute;left:45pt;width:510pt} img{float:left;width:280pt;height:210pt;margin-right:30pt}
      h2{font-size:16pt}p{margin-top:32pt}</style>${html.join('')}`,
        out,
      )
  }
  return { items, answer, values, gaps: [] }
}
