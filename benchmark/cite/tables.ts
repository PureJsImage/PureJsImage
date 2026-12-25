// Tables with a known row label and headings for every value, as HTML that a browser prints to PDF.

/** A value with the words that a right citation names. */
export interface Known {
  readonly value: string
  /** Names of the row, from the group to the row itself. */
  readonly label: readonly string[]
  /** Headings of the column, from the top. */
  readonly headings: readonly string[]
  readonly title: string
  /** The line above a group of rows that names it. */
  readonly section: string
}

export interface TableFile {
  readonly name: string
  readonly html: string
  /** Turn of the page in the file. The printed page is sideways and the turn makes it upright. */
  readonly rotate: 0 | 90 | 270
  readonly known: readonly Known[]
}

/** Numbers in a fixed order for each seed (mulberry32). */
export function random(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const rows = [
  'Channel 1',
  'Channel 6',
  'Channel 11',
  '802.11b',
  '802.11g',
  '802.11n HT20',
  '802.11n HT40',
  'Low band',
  'Middle band',
  'High band',
  'Copper',
  'Aluminium',
  'Iron and steel',
  'Zinc',
  'Nickel alloys',
  'North',
  'South coast',
  'Upper valley',
  'Harbour district',
  'Sample A',
  'Sample B',
  'Sample C-2',
  'Blank',
  'Reference cell',
  'Net sales',
  'Cost of sales',
  'Gross profit',
  'Other income',
  'Income taxes',
  'Total',
  'Rent and utilities',
  'Research and development expenses',
  'Selling, general and administrative expenses',
  'Battery, 3.7 V',
  'Adapter with a long cable for use outdoors',
  'Spring',
  'Summer',
  'Autumn',
  'Winter',
  '1',
  '2',
  '3',
  '4',
  '-20 °C',
  '25 °C',
  '60 °C',
  'Mode 1 (TX)',
  'Mode 2 (RX)',
  'Standby',
]
const heads = [
  'Output power (dBm)',
  'Frequency (MHz)',
  'Limit (dBm)',
  'Margin (dB)',
  'Peak (dBµV/m)',
  'Average (dBµV/m)',
  'Gain (dBi)',
  'Duty cycle (%)',
  'Current (mA)',
  'Voltage',
  'Loss',
  'Weight in kg',
  'Mean',
  'Median',
  'SD',
  'Min.',
  'Max.',
  'n',
  'p',
  'Price',
  'Quantity',
  'Amount ($)',
  'Change from last year (%)',
  'Uncertainty',
  'Yield (t/ha)',
  'Measured value',
  'Corrected reading at 3 m',
  'Total',
  'F95',
  'F50',
  'F5',
  'Share of all sites',
  'Depth',
  'Recovery (%)',
  'RMS error',
]
const groups = [
  'Before treatment',
  'After treatment',
  'Antenna 0',
  'Antenna 1',
  'Horizontal',
  'Vertical',
  '2023',
  '2024',
  '2025',
  'Three months ended June 30',
  'Test site',
  'Control',
  'Oil (MMBO)',
  'Gas (BCFG)',
  'Indoor',
  'Outdoor',
]
const sections = [
  'Conducted',
  'Radiated',
  'Coastal wells',
  'Inland wells',
  'Assets',
  'Liabilities',
  'Phase I',
  'Phase II',
]
const subjects = [
  'Measured output power',
  'Water use by region',
  'Results of the second run',
  'Statement of income',
  'Metal prices',
  'Comparison of both methods',
  'Emission levels',
]
const sentence =
  'The setup was the same in all runs, and each value is the mean of three readings taken on one day. A cable of 2 m joined the unit to the meter. Readings below the noise floor of the receiver were left out, and the remaining ones were corrected for the loss of the cable before they were compared with the limit.'

const safe = (text: string) => text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;')

interface Table {
  readonly html: string
  readonly known: readonly Known[]
}

type Look = 'grid' | 'lines' | 'book' | 'none' | 'striped' | 'shaded'

export function tableFile(seed: number): TableFile {
  const next = random(seed)
  const int = (from: number, to: number) => from + Math.floor(next() * (to - from + 1))
  const pick = <T>(list: readonly T[]): T => {
    const one = list[int(0, list.length - 1)]
    if (one === undefined) throw new RangeError('Nothing to pick from.')
    return one
  }
  const some = <T>(list: readonly T[], count: number): T[] => {
    const left = [...list]
    return Array.from({ length: count }, () => left.splice(int(0, left.length - 1), 1)).flat()
  }
  const used = new Set<string>()
  /** No value stands twice in a file, so that a search needs no other words. */
  const number = (form: number): string => {
    for (;;) {
      const plain = next() * 10 ** int(0, form === 2 ? 5 : 2) + 1
      const text =
        form === 0
          ? plain.toFixed(2)
          : form === 1
            ? (plain - 40).toFixed(2).replace('-', next() < 0.5 ? '−' : '-')
            : form === 2
              ? Math.round(plain + 1000).toLocaleString('en-US')
              : form === 3
                ? `(${plain.toFixed(2)})`
                : `${plain.toFixed(2)}%`
      const digits = text.replace(/\D/gu, '')
      if (digits.length < 3 || used.has(digits)) continue
      used.add(digits)
      return text
    }
  }

  const table = (index: number, narrow: boolean): Table => {
    const look = pick<Look>(['grid', 'grid', 'lines', 'book', 'book', 'none', 'striped', 'shaded'])
    const columns = narrow ? int(2, 4) : int(2, 8)
    const spanning = columns > 3 && next() < 0.45
    const grouped = next() < 0.25
    const sectioned = !grouped && next() < 0.3
    const count = int(3, narrow ? 7 : 16)
    const title = `Table ${index}${pick([':', '.', '.'])} ${pick(subjects)}`
    const below = next() < 0.35
    const titled = next() < 0.85
    const corner = pick(['', 'Item', 'Setting', 'Test case'])
    const columnHeads = some(heads, columns)
    const forms = columnHeads.map(() => pick([0, 0, 1, 2, 3, 4]))
    const names = some(rows, count)
    // Wide headings over two or three columns each. Some columns stay without one.
    const over: (string | undefined)[] = columnHeads.map(() => undefined)
    const spans: { readonly text: string; readonly columns: number }[] = []
    if (spanning) {
      const tops = some(groups, 4)
      let at = next() < 0.3 ? 1 : 0
      if (at) spans.push({ text: '', columns: 1 })
      while (at < columns) {
        const wide = Math.min(columns - at, int(2, 3))
        const text = wide > 1 ? (tops.pop() ?? '') : ''
        for (let i = at; i < at + wide; i++) over[i] = text || undefined
        spans.push({ text, columns: wide })
        at += wide
      }
      // The same names stand under each wide heading in many tables.
      if (next() < 0.5) {
        const [a, b, c] = some(heads, 3)
        let start = 0
        for (const { text, columns: wide } of spans) {
          if (text) for (let i = 0; i < wide; i++) columnHeads[start + i] = [a, b, c][i] ?? ''
          start += wide
        }
      }
    }
    const align = pick(['right', 'right', 'center', 'left', 'decimal'])
    // Without lines, only the middle shows the columns of a wide heading.
    const headAlign = align === 'decimal' ? 'right' : pick([align, 'center'])
    const vertical = pick(['bottom', 'bottom', 'middle', 'top'])
    const known: Known[] = []
    const cell = (tag: string, text: string, more = '') => `<${tag}${more}>${safe(text)}</${tag}>`
    const label = (text: string, span: number) =>
      cell('th', text, ` class="label"${span > 1 ? ` rowspan="${span}"` : ''}`)
    const headRows: string[] = []
    const left = grouped ? 2 : 1
    if (spanning) {
      headRows.push(
        `<tr>${cell('th', corner, ` class="label" colspan="${left}" rowspan="2"`)}${spans
          .map(({ text, columns: wide }) =>
            text
              ? `<th class="wide" colspan="${wide}"><span>${safe(text)}</span></th>`
              : '<th></th>'.repeat(wide),
          )
          .join('')}</tr>`,
        `<tr>${columnHeads.map((text) => cell('th', text)).join('')}</tr>`,
      )
    } else
      headRows.push(
        `<tr>${cell('th', corner, ` class="label" colspan="${left}"`)}${columnHeads.map((text) => cell('th', text)).join('')}</tr>`,
      )
    const body: string[] = []
    const groupNames = some(sections, 4)
    let group = ''
    let leftInGroup = 0
    for (const [i, name] of names.entries()) {
      let start = ''
      if ((grouped || sectioned) && !leftInGroup) {
        leftInGroup = Math.min(names.length - i, int(2, 5))
        group = groupNames.pop() ?? 'Other'
        if (grouped) start = label(group, leftInGroup)
        else
          body.push(
            `<tr>${cell('th', group, ` class="label section" colspan="${columns + 1}"`)}</tr>`,
          )
      }
      leftInGroup = Math.max(0, leftInGroup - 1)
      const cells = columnHeads.map((_, column) => {
        const text = next() < 0.04 ? pick(['-', 'n/a', '']) : number(forms[column] ?? 0)
        if (/\d/u.test(text)) {
          const wide = over[column]
          known.push({
            value: text,
            label: [...(grouped ? [group] : []), name],
            headings: [...(wide ? [wide] : []), columnHeads[column] ?? ''],
            title: titled ? title : '',
            section: sectioned ? group : '',
          })
        }
        return cell('td', text)
      })
      body.push(`<tr>${start}${label(name, 1)}${cells.join('')}</tr>`)
    }
    const caption = titled ? `<p class="caption">${safe(title)}</p>` : ''
    const css = `font-size:${pick(narrow ? [7, 7.5, 8, 8.5] : [7.5, 8.5, 9, 10])}pt;--above:${pick([1, 2, 4])}px;--beside:${pick(narrow ? [4, 5, 7] : [5, 8, 14])}px;--align:${align === 'decimal' ? 'right' : align};--head:${headAlign};--wide:${look === 'grid' || look === 'book' ? headAlign : 'center'};--vertical:${vertical};--weight:${pick([400, 700, 700])}${next() < 0.4 ? ';width:100%' : ''}`
    const html = `<div class="block">${below ? '' : caption}<table class="${look}" style="${css}"><thead>${headRows.join('')}</thead><tbody>${body.join('')}</tbody></table>${below ? caption : ''}</div>`
    return { html, known }
  }

  const kind = pick([
    'plain',
    'plain',
    'plain',
    'columns',
    'beside',
    'long',
    'turned',
    'rotated',
  ] as const)
  const text = `<p>${sentence}</p>`
  const known: Known[] = []
  const add = (made: Table) => {
    known.push(...made.known)
    return made.html
  }
  let body: string
  if (kind === 'columns')
    body = `<div class="columns">${text}${add(table(1, true))}${text}${text}${add(table(2, true))}${text}${text}</div>`
  else if (kind === 'beside')
    body = `${text}<div class="beside">${add(table(1, true))}${add(table(2, true))}</div>${text}`
  else if (kind === 'long') {
    // The body runs over the page break, and the browser repeats the headings.
    body = `${text.repeat(8)}${add(table(1, false))}${text}${add(table(2, false))}${text}`
  } else
    body = `${text}${add(table(1, false))}${text}${next() < 0.5 ? add(table(2, false)) : ''}${text}`
  if (kind === 'turned') body = `<div class="turned">${body}</div>`
  const font = pick([
    'Helvetica, Arial, sans-serif',
    'Times New Roman, serif',
    'Georgia, serif',
    'Verdana, sans-serif',
  ])
  const landscape = kind === 'rotated'
  const html = `<!doctype html><meta charset="utf-8"><style>
@page { size: ${landscape ? '11in 8.5in' : '8.5in 11in'}; margin: 0.7in }
body { font: 10pt ${font}; margin: 0 }
p { margin: 0 0 9pt; line-height: 1.3 }
.caption { font-size: 9pt; margin: 5pt 0 4pt }
.block { margin: 6pt 0 14pt; break-inside: ${kind === 'long' ? 'auto' : 'avoid'} }
.columns { columns: 2; column-gap: 0.3in }
.beside { display: flex; gap: 0.35in; align-items: flex-start }
.turned { writing-mode: vertical-rl; height: 9.4in }
.turned table { writing-mode: vertical-rl }
table { border-collapse: collapse }
td, th { padding-block: var(--above); padding-inline: var(--beside); text-align: var(--align); font-weight: 400 }
thead th { font-weight: var(--weight); text-align: var(--head); vertical-align: var(--vertical) }
thead th.wide { text-align: var(--wide) }
th.label { text-align: left }
th.section { font-weight: 700 }
.grid td, .grid th { border: 0.75pt solid #000 }
.lines tr { border-block-end: 0.5pt solid #888 }
.book { border-block-start: 1pt solid #000; border-block-end: 1pt solid #000 }
.book thead { border-block-end: 0.5pt solid #000 }
.book th.wide span { display: block; border-block-end: 0.5pt solid #000 }
.striped tbody tr:nth-child(even) { background: #eee }
.shaded thead { background: #dde4ee }
.shaded tr { border-block-end: 0.5pt solid #fff }
* { print-color-adjust: exact }
</style>${body}`
  return {
    name: `${seed}-${kind}`,
    html,
    rotate: landscape ? pick([90, 270] as const) : 0,
    known,
  }
}

const latin = (text: string) => new TextEncoder().encode(text)

/**
 * Turn every page of a printed file. A new version of each page object goes to the end of the file, as
 * a PDF editor does it. The page of the browser is upright, so its content is turned back first.
 */
export function turnedPages(bytes: Uint8Array, rotate: 90 | 270): Uint8Array {
  const text = new TextDecoder('latin1').decode(bytes)
  const start = /startxref\s+(\d+)\s+%%EOF\s*$/u.exec(text)?.[1]
  const trailer = /trailer\s*<<([\s\S]*?)>>\s*startxref/u.exec(text)?.[1]
  const size = Number(/\/Size (\d+)/u.exec(trailer ?? '')?.[1])
  if (!start || !trailer || !size)
    throw new Error('This PDF was not written by the expected program.')
  let next = size
  let added = '\n'
  const entries: string[] = []
  const object = (id: number, body: string) => {
    entries.push(`${id} 1\n${String(bytes.length + added.length).padStart(10, '0')} 00000 n \n`)
    added += `${id} 0 obj\n${body}\nendobj\n`
  }
  for (const match of text.matchAll(/(\d+) 0 obj\s*(<<\/Type \/Page\n[\s\S]*?)\nendobj/gu)) {
    const [, id = '', page = ''] = match
    const box = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/u.exec(page)
    const contents = /\/Contents (\d+ 0 R)/u.exec(page)?.[1]
    if (!box || !contents) throw new Error('This page has no size.')
    const [width, height] = [Number(box[1]), Number(box[2])]
    const matrix = rotate === 90 ? `0 1 -1 0 ${height} 0` : `0 -1 1 0 0 ${width}`
    const [before, after] = [next++, next++]
    const stream = (own: string) => `<</Length ${own.length}>>\nstream\n${own}\nendstream`
    object(before, stream(`q ${matrix} cm\n`))
    object(after, stream('\nQ'))
    object(
      Number(id),
      page
        .replace(box[0], `/MediaBox [0 0 ${height} ${width}] /Rotate ${rotate}`)
        .replace(`/Contents ${contents}`, `/Contents [${before} 0 R ${contents} ${after} 0 R]`),
    )
  }
  const xref = bytes.length + added.length
  added += `xref\n${entries.join('')}trailer\n<<${trailer.replace(/\/Size \d+/u, `/Size ${next}`)}/Prev ${start}>>\nstartxref\n${xref}\n%%EOF\n`
  const tail = latin(added)
  const result = new Uint8Array(bytes.length + tail.length)
  result.set(bytes)
  result.set(tail, bytes.length)
  return result
}
