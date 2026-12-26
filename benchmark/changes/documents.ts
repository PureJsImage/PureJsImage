// Pairs of PDF files with known changes. Four programs write them: Chrome, ReportLab, Cairo and LibreOffice.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp, { type Sharp } from 'sharp'
import { boxOf, gone, leastVisible, png, rawOf, visibleIn } from './edit.ts'
import { type Half, pool } from './pool.ts'
import type { Random } from './random.ts'
import type { TrueDocument, TrueFigure, TrueWords } from './truth.ts'

type Block =
  | { readonly kind: 'title'; readonly text: string }
  | { readonly kind: 'words'; readonly text: string }
  | { readonly kind: 'break' }
  | {
      readonly kind: 'photo'
      readonly file: string
      readonly caption: string
      readonly width: number
    }
  | {
      readonly kind: 'table'
      readonly caption: string
      readonly rows: readonly (readonly string[])[]
    }
interface Doc {
  readonly font: 'serif' | 'sans'
  readonly size: number
  readonly paper: 'a4' | 'letter'
  readonly grid: boolean
  readonly header: string
  readonly blocks: readonly Block[]
}
const programs = ['chrome', 'reportlab', 'cairo', 'libreoffice', 'chrome and ghostscript'] as const
type Program = (typeof programs)[number]

function run(command: string, args: readonly string[]) {
  // Ubuntu lets Ghostscript keep its temporary files in /tmp only.
  const env = command === 'gs' ? { ...process.env, TMPDIR: '/tmp' } : process.env
  const { status, signal, stderr, error } = spawnSync(command, args, { env, maxBuffer: 1 << 28 })
  if (error) throw error
  if (status !== 0) throw new Error(`${command}: ${signal ?? stderr.toString().slice(-1500)}`)
}

const escaped = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
function html(doc: Doc) {
  const family = doc.font === 'serif' ? 'Liberation Serif' : 'Liberation Sans'
  const image = (file: string) => `data:image/jpeg;base64,${readFileSync(file).toString('base64')}`
  const body = doc.blocks.map((block) => {
    if (block.kind === 'title') return `<h2>${escaped(block.text)}</h2>`
    if (block.kind === 'words') return `<p>${escaped(block.text)}</p>`
    if (block.kind === 'break') return '<div style="page-break-after:always"></div>'
    if (block.kind === 'photo')
      return `<div class="photo"><img src="${image(block.file)}" width="${Math.round((block.width * 96) / 72)}"><p>${escaped(block.caption)}</p></div>`
    const [heads = [], ...rows] = block.rows
    const cells = (row: readonly string[], tag: string) =>
      `<tr>${row.map((cell) => `<${tag}>${escaped(cell)}</${tag}>`).join('')}</tr>`
    return `<p>${escaped(block.caption)}</p><table${doc.grid ? ' border="1"' : ''} cellspacing="0" cellpadding="4"><thead>${cells(heads, 'th')}</thead>${rows.map((row) => cells(row, 'td')).join('')}</table>`
  })
  return `<!doctype html><meta charset="utf-8"><style>body{font:${doc.size}pt/1.35 "${family}"}h2{font-size:1.4em}.photo{break-inside:avoid}td{text-align:right}td:first-child{text-align:left}td,th{padding:3px 9px}</style>${body.join('\n')}`
}

/** Starts Chrome when the first file needs it. */
let browser: import('playwright').Browser | undefined
async function chrome(doc: Doc, out: string) {
  const { chromium } = await import('playwright')
  browser ??= await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage()
  await page.setContent(html(doc), { waitUntil: 'load' })
  const line = (text: string, side: string) =>
    `<div style="font-size:8px;width:100%;padding:0 50px;text-align:${side}">${text}</div>`
  await page.pdf({
    path: out,
    format: doc.paper === 'letter' ? 'Letter' : 'A4',
    margin: { top: '60px', bottom: '60px', left: '60px', right: '60px' },
    displayHeaderFooter: true,
    headerTemplate: line(escaped(doc.header), 'left'),
    footerTemplate: line('Page <span class="pageNumber"></span>', 'right'),
  })
  await page.close()
}
export const closeBrowser = () => browser?.close()

const python = process.env.CHANGES_PYTHON ?? 'python3'
async function write(doc: Doc, by: Program, out: string, scratch: string) {
  if (by === 'chrome') return chrome(doc, out)
  if (by === 'chrome and ghostscript') {
    const first = join(scratch, 'first.pdf')
    await chrome(doc, first)
    return run('gs', [
      '-q',
      '-dBATCH',
      '-dNOPAUSE',
      '-sDEVICE=pdfwrite',
      `-sOutputFile=${out}`,
      first,
    ])
  }
  if (by === 'libreoffice') {
    const page = join(scratch, `${basename(out, '.pdf')}.html`)
    writeFileSync(page, html(doc))
    const profile = pathToFileURL(join(scratch, 'office')).href
    run('soffice', [
      ...[
        `-env:UserInstallation=${profile}`,
        '--headless',
        '--convert-to',
        'pdf:writer_web_pdf_Export',
      ],
      ...['--outdir', scratch, page],
    ])
    return renameSync(join(scratch, basename(out)), out)
  }
  const job = join(scratch, 'job.json')
  writeFileSync(job, JSON.stringify({ by, out, doc }))
  run(python, ['-I', join(import.meta.dirname, 'flow.py'), job])
}

/** The pages as pictures, in a PDF without words. */
async function scan(pdf: string, dpi: number, quality: number, scratch: string) {
  const prefix = join(scratch, `scan-${basename(pdf, '.pdf')}`)
  run('pdftoppm', ['-r', String(dpi), '-png', pdf, prefix])
  const { readdirSync } = await import('node:fs')
  const names = readdirSync(scratch).filter(
    (name) => name.startsWith(basename(prefix)) && name.endsWith('.png'),
  )
  const pages = []
  for (const name of names.sort()) {
    const file = join(scratch, name.replace('.png', '.jpg'))
    const { width, height } = await sharp(join(scratch, name)).jpeg({ quality }).toFile(file)
    pages.push({ file, width: (width * 72) / dpi, height: (height * 72) / dpi })
  }
  const job = join(scratch, 'scan.json')
  writeFileSync(job, JSON.stringify({ by: 'scan', out: pdf, doc: { pages } }))
  run(python, ['-I', join(import.meta.dirname, 'flow.py'), job])
  return names.map((name) => join(scratch, name))
}

const things = [
  'pump',
  'fan',
  'heater',
  'motor',
  'valve',
  'sensor',
  'charger',
  'display',
  'housing',
  'antenna',
  'filter',
  'bearing',
  'relay',
  'coil',
  'frame',
  'lamp',
] as const
const places = [
  'the north wall',
  'the test bench',
  'the small tank',
  'the second floor',
  'the outer case',
  'the cold chamber',
  'the main line',
  'the roof',
] as const
const people = [
  'The laboratory',
  'The operator',
  'The supplier',
  'Our team',
  'The inspector',
] as const

/** Sentences that say something else each time. */
function sentence(random: Random) {
  const [thing, other] = random.shuffle(things)
  const n = (low: number, high: number, digits = 0) => random.between(low, high).toFixed(digits)
  return random.pick([
    `The ${thing} ran for ${n(2, 96)} hours at ${n(12, 85)} °C before the ${other} was opened.`,
    `${random.pick(people)} measured ${n(1, 40, 1)} mm between the ${thing} and ${random.pick(places)}.`,
    `After ${n(3, 60)} days the ${thing} near ${random.pick(places)} showed no wear, and the ${other} was cleaned.`,
    `A new ${thing} needs ${n(3, 90)} minutes to settle, so the first ${n(2, 30)} readings were left out.`,
    `${random.pick(people)} replaced the ${thing} because its ${other} made a noise of ${n(40, 75, 1)} dB.`,
    `The ${thing} must be checked every ${n(2, 24)} months, and the ${other} every ${n(2, 24)} weeks.`,
    `With the ${other} closed, the flow through the ${thing} fell from ${n(50, 90, 1)} to ${n(10, 49, 1)} litres.`,
    `Samples ${n(100, 499)} and ${n(500, 999)} came from ${random.pick(places)} and were kept with the ${thing}.`,
  ])
}
const paragraph = (random: Random) =>
  Array.from({ length: random.whole(2, 5) }, () => sentence(random)).join(' ')

function table(random: Random, number: number): Block {
  const letter = String.fromCharCode(65 + random.whole(0, 25))
  const units = random.shuffle([
    'Power (W)',
    'Current (A)',
    'Noise (dB)',
    'Mass (kg)',
    'Speed (rpm)',
    'Pressure (kPa)',
    'Voltage (V)',
  ])
  const columns = random.whole(3, 5)
  const digits = units.map(() => random.whole(0, 2))
  const start = random.whole(1, 40)
  return {
    kind: 'table',
    caption: `Table ${number}. Results of the ${random.pick(things)} tests at ${random.pick(places)}.`,
    rows: [
      ['Sample', ...units.slice(0, columns)],
      ...Array.from({ length: random.whole(5, 14) }, (_, i) => [
        `${letter}-${String(start + i).padStart(2, '0')}`,
        ...units.slice(0, columns).map((_, c) => random.between(2, 980).toFixed(digits[c])),
      ]),
    ],
  }
}

interface Kept {
  readonly doc: Doc
  /** Photos without loss, by the file that the document shows. */
  readonly photos: Map<string, string>
}
async function document(
  random: Random,
  half: Half,
  scratch: string,
  catalog: boolean,
): Promise<Kept> {
  const files = random.shuffle(pool('photos', half))
  const photos = new Map<string, string>()
  let [figure, tables] = [0, 0]
  async function photo(caption: string, width: number): Promise<Block> {
    const source = files.pop()
    if (!source) throw new Error('Not enough photos')
    const file = join(scratch, `photo-${++figure}.jpg`)
    const first = join(scratch, `photo-${figure}.png`)
    await sharp(source).resize({ width: 1000, height: 640, fit: 'cover' }).toFile(first)
    await sharp(first).jpeg({ quality: 88 }).toFile(file)
    photos.set(file, first)
    return { kind: 'photo', file, caption, width }
  }
  const blocks: Block[] = []
  if (catalog) {
    const first = random.whole(100, 880)
    for (let i = 0; i < random.whole(8, 12); i++) {
      if (i && i % 3 === 0) blocks.push({ kind: 'break' })
      const name = `P-${first + i} ${random.pick(['Large', 'Small', 'Quiet', 'Blue', 'Light', 'Old'])} ${random.pick(things)}`
      blocks.push(await photo(name, 250), {
        kind: 'words',
        text: `Made for ${random.pick(places)}, order number ${random.whole(10000, 99999)}, ${random.between(9, 400).toFixed(2)} EUR`,
      })
    }
  } else
    for (let part = 1; part <= random.whole(3, 5); part++) {
      if (part > 1) blocks.push({ kind: 'break' })
      blocks.push({
        kind: 'title',
        text: `${part}. Report on the ${random.pick(things)} at ${random.pick(places)}`,
      })
      for (let i = random.whole(2, 5); i > 0; i--)
        blocks.push({ kind: 'words', text: paragraph(random) })
      if (random.chance(0.75)) blocks.push(table(random, ++tables))
      if (random.chance(0.6))
        blocks.push(
          await photo(
            `Figure ${figure + 1}. The ${random.pick(things)} at ${random.pick(places)}, seen on day ${random.whole(2, 90)}.`,
            random.whole(200, 320),
          ),
        )
      blocks.push({ kind: 'words', text: paragraph(random) })
    }
  return {
    photos,
    doc: {
      font: random.pick(['serif', 'sans']),
      size: random.pick([9.5, 10, 11, 12]),
      paper: random.pick(['a4', 'letter']),
      grid: random.chance(0.5),
      header: `Workshop report ${random.whole(100, 999)}, printed on ${random.whole(1, 28)} ${random.pick(['March', 'April', 'May', 'June'])} 2025`,
      blocks,
    },
  }
}

const otherDigit = (random: Random, digit: string) => {
  for (;;) {
    const next = String(random.whole(1, 9))
    if (next !== digit) return next
  }
}
/** One or two digits of a number are new. */
function otherNumber(random: Random, text: string) {
  const at = random.pick([...text].flatMap((sign, i) => (/\d/.test(sign) ? [i] : [])))
  return `${text.slice(0, at)}${otherDigit(random, text[at] ?? '')}${text.slice(at + 1)}`
}

const kinds = [
  'value',
  'value',
  'word',
  'paragraph moved',
  'paragraph new',
  'paragraph gone',
  'row new',
  'row gone',
  'order',
  'photo other',
  'photo edited',
  'photo mirrored',
  'photos exchanged',
  'date',
] as const
type Kind = (typeof kinds)[number]

export async function makeDocuments(
  random: Random,
  folder: string,
  name: string,
  half: Half,
  index: number,
): Promise<TrueDocument> {
  const scratch = mkdtempSync(join(tmpdir(), 'd-'))
  try {
    const by = programs[index % programs.length] ?? 'chrome'
    const scanned = index % 10 === 6
    const nothing = index % 10 === 9
    const otherLayout = index % 10 === 3
    const { doc, photos } = await document(random, half, scratch, index % 4 === 2)
    let blocks = [...doc.blocks]
    let header = doc.header
    const words: TrueWords[] = []
    const figures: TrueFigure[] = []
    const made: string[] = []
    const touched = new Set<Block>()
    const free = (test: (block: Block) => boolean) => {
      const found = blocks.filter((block) => test(block) && !touched.has(block))
      return found.length ? random.pick(found) : undefined
    }
    const replace = (before: Block, after: Block) => {
      blocks = blocks.map((block) => (block === before ? after : block))
      touched.add(after)
    }
    let count = 0
    const save = async (first: string, change: (picture: Sharp) => Sharp = (p) => p) => {
      const file = join(scratch, `new-${++count}.jpg`)
      await change(sharp(first))
        .resize({ width: random.whole(560, 1000) })
        .jpeg({ quality: random.whole(60, 90) })
        .toFile(file)
      return file
    }
    // The new file holds every photo saved again.
    for (const block of blocks)
      if (block.kind === 'photo') {
        const next = { ...block, file: await save(photos.get(block.file) ?? '') }
        photos.set(next.file, photos.get(block.file) ?? '')
        blocks = blocks.map((one) => (one === block ? next : one))
      }
    async function change(kind: Kind) {
      if (kind === 'date') {
        if (by === 'libreoffice' || header !== doc.header) return
        header = header.replace(/on \d+ \w+/, `on ${random.whole(1, 28)} September`)
        words.push({ kind: 'running', old: doc.header, new: header, made: kind })
        return
      }
      if (kind === 'order') {
        const parts: Block[][] = [[]]
        for (const block of blocks)
          if (block.kind === 'break') parts.push([])
          else parts.at(-1)?.push(block)
        if (parts.length < 2) return
        const [first, ...rest] = parts
        blocks = [...rest, first ?? []].flatMap((part, i) =>
          i ? [{ kind: 'break' } as const, ...part] : part,
        )
        made.push('pages in another order')
        return
      }
      if (kind === 'value' || kind === 'row new' || kind === 'row gone') {
        const block = free(({ kind }) => kind === 'table')
        if (block?.kind !== 'table') return
        const row = random.whole(2, block.rows.length - 2)
        const cells = block.rows[row] ?? []
        const [label = ''] = cells
        if (kind === 'value') {
          const column = random.whole(1, cells.length - 1)
          const old = cells[column] ?? ''
          const next = otherNumber(random, old)
          words.push({ kind: 'value', old, new: next, near: label, made: kind })
          replace(block, {
            ...block,
            rows: block.rows.map((line, r) =>
              r === row ? line.map((cell, c) => (c === column ? next : cell)) : line,
            ),
          })
        } else if (kind === 'row gone') {
          words.push({ kind: 'line-gone', old: cells.join(' '), near: label, made: kind })
          replace(block, { ...block, rows: block.rows.filter((_, r) => r !== row) })
        } else {
          const extra = [`${label}b`, ...cells.slice(1).map((cell) => otherNumber(random, cell))]
          words.push({ kind: 'line-new', new: extra.join(' '), near: `${label}b`, made: kind })
          replace(block, { ...block, rows: block.rows.toSpliced(row + 1, 0, extra) })
        }
        return
      }
      if (kind.startsWith('paragraph') || kind === 'word') {
        const block = free((one) => one.kind === 'words')
        if (block?.kind !== 'words') return
        const at = blocks.indexOf(block)
        if (kind === 'word') {
          const [old] = random.shuffle([...block.text.matchAll(/\d+(?:\.\d+)?/g)])
          if (!old) return
          const next = otherNumber(random, old[0])
          const text = `${block.text.slice(0, old.index)}${next}${block.text.slice(old.index + old[0].length)}`
          const around = block.text.slice(0, old.index).trim().split(' ').slice(-3).join(' ')
          words.push({ kind: 'words', old: old[0], new: next, near: around, made: kind })
          replace(block, { ...block, text })
        } else if (kind === 'paragraph gone') {
          words.push({ kind: 'line-gone', old: block.text, made: kind })
          blocks = blocks.filter((one) => one !== block)
        } else if (kind === 'paragraph new') {
          const extra: Block = { kind: 'words', text: paragraph(random) }
          touched.add(extra)
          words.push({ kind: 'line-new', new: extra.text, made: kind })
          blocks = blocks.toSpliced(at + 1, 0, extra)
        } else {
          const rest = blocks.filter((one) => one !== block)
          touched.add(block)
          blocks = rest.toSpliced((at + random.whole(2, rest.length - 1)) % rest.length, 0, block)
          made.push('paragraph moved')
        }
        return
      }
      const block = free((one) => one.kind === 'photo')
      if (block?.kind !== 'photo') return
      const first = photos.get(block.file) ?? ''
      if (kind === 'photo other') {
        const source = random.pick(
          pool('photos', half).filter((file) => !file.includes(basename(first))),
        )
        const file = await save(source, (picture) =>
          picture.resize({ width: 1000, height: 640, fit: 'cover' }),
        )
        // sharp keeps the last size only, so cut the new photo to the shape of the old one first.
        await sharp(
          await sharp(source).resize({ width: 1000, height: 640, fit: 'cover' }).toBuffer(),
        )
          .resize({ width: 800 })
          .jpeg({ quality: 80 })
          .toFile(`${file}.x.jpg`)
        replace(block, { ...block, file: `${file}.x.jpg` })
        figures.push({ caption: block.caption, verdict: ['other'], made: kind })
      } else if (kind === 'photo mirrored') {
        replace(block, { ...block, file: await save(first, (picture) => picture.flop()) })
        figures.push({ caption: block.caption, verdict: ['mirrored'], made: kind })
      } else if (kind === 'photo edited') {
        const raw = await rawOf(sharp(first))
        for (;;) {
          const next = await gone(random, raw)
          const box = next && boxOf(next.before, next.after, 60)
          if (!next || !box || box[2] * box[3] < 1200) continue
          const file = join(scratch, `edit-${++count}.png`)
          await png(next.after).png().toFile(file)
          replace(block, { ...block, file: await save(file) })
          break
        }
        figures.push({ caption: block.caption, verdict: ['edited'], made: kind })
      } else {
        touched.add(block)
        const second = free((one) => one.kind === 'photo')
        touched.delete(block)
        if (second?.kind !== 'photo') return
        // Only the pictures change places. The captions and everything else stay.
        const [a, b] = [block.file, second.file]
        replace(block, { ...block, file: b })
        replace(second, { ...second, file: a })
        figures.push(
          { caption: block.caption, was: second.caption, verdict: ['other'], made: kind },
          { caption: second.caption, was: block.caption, verdict: ['other'], made: kind },
        )
      }
    }
    if (scanned) for (const kind of ['value', 'word', 'photo edited'] as const) await change(kind)
    else if (!nothing && !otherLayout)
      for (let i = 0; i < random.whole(4, 6); i++)
        await change(kinds[(index * 5 + i) % kinds.length] ?? 'value')
    const layout = otherLayout
      ? {
          size: doc.size === 12 ? 10 : 12,
          font: doc.font === 'serif' ? ('sans' as const) : ('serif' as const),
        }
      : {}
    if (otherLayout) made.push('other font and size')
    mkdirSync(folder, { recursive: true })
    const [old, next] = [join(folder, 'old.pdf'), join(folder, 'new.pdf')]
    const second = otherLayout ? (by === 'libreoffice' ? 'reportlab' : 'libreoffice') : by
    // LibreOffice writes no header here, so both files leave it out.
    const plain = by === 'libreoffice' || second === 'libreoffice'
    await write({ ...doc, header: plain ? '' : doc.header }, by, old, scratch)
    await write({ ...doc, ...layout, header: plain ? '' : header, blocks }, second, next, scratch)
    if (scanned) {
      const dpi = random.whole(100, 150)
      const before = await scan(old, dpi, 80, scratch)
      const after = await scan(next, dpi, 70, scratch)
      // Every page is one picture now. The ones that look different have changed. A photo that was
      // written again has single pixels that differ.
      words.length = 0
      figures.length = 0
      for (const [i, page] of before.entries()) {
        const [one, two] = [await rawOf(sharp(page)), await rawOf(sharp(after[i] ?? page))]
        const box = boxOf(one, two, 60)
        if (box && visibleIn(one, two, box) >= leastVisible)
          figures.push({
            caption: `page ${i + 1}`,
            verdict: ['edited'],
            made: `scan, ${box.join(' ')}`,
          })
      }
    }
    return { kind: 'document', name, by: [by, second], words, figures, made, scanned }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
