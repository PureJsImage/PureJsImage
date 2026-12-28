// The test reports. All devices, laboratories and numbers are invented.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DataPlace, PagePlace, TrueValue, Truth } from '../truth.ts'
import { type Document, type Mark, type Op, type Sheet, type Tools, writePdf } from './document.ts'

export type Maker = (tools: Tools, folder: string) => Promise<Truth>
type Places = ReadonlyMap<string, PagePlace | DataPlace>

const paper = { width: 595, height: 842 } as const
const wide = { width: 842, height: 595 } as const

/** The same numbers in every run, for the values that nobody asks about. */
function chance(seed: number) {
  let state = seed
  return (low: number, high: number, digits: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0
    return (low + ((state >>> 8) / 2 ** 24) * (high - low)).toFixed(digits)
  }
}
function value(places: Places, mark: string, one: Omit<TrueValue, 'places'>): TrueValue {
  const place = places.get(mark)
  if (!place) throw new Error(`No place for ${mark}`)
  return { ...one, places: [place] }
}

const write = (
  x: number | 'after',
  y: number,
  text: string,
  more: Partial<Extract<Op, { kind: 'text' }>> = {},
): Op => ({
  ...{ kind: 'text', x, y, size: 10, text },
  ...more,
})
/** Text in lines of at most `width` letters. */
function paragraph(x: number, y: number, text: string, width = 92): Op[] {
  const lines = ['']
  for (const word of text.split(' ')) {
    const last = lines.at(-1) ?? ''
    if (last && last.length + word.length >= width) lines.push(word)
    else lines[lines.length - 1] = last ? `${last} ${word}` : word
  }
  return lines.map((line, index) => write(x, y + 14 * index, line))
}
interface Cell {
  readonly text: string
  readonly mark?: string | undefined
  /** The number of rows that this cell takes. The cells below it are left out as undefined. */
  readonly rows?: number
}
type Row = readonly (Cell | string | undefined)[]
export function table(
  x: number,
  y: number,
  widths: readonly number[],
  rows: readonly Row[],
  height = 20,
): Op[] {
  const ops: Op[] = []
  const right = x + widths.reduce((sum, width) => sum + width, 0)
  const line = (x1: number, y1: number, x2: number, y2: number) =>
    ops.push({ kind: 'line', x1, y1, x2, y2 })
  line(x, y, right, y)
  let edge = x
  for (const width of [0, ...widths]) {
    edge += width
    line(edge, y, edge, y + height * rows.length)
  }
  rows.forEach((row, index) => {
    let left = x
    row.forEach((entry, column) => {
      const cell = typeof entry === 'string' ? { text: entry } : entry
      const width = widths[column] ?? 0
      const below = rows[index + 1]
      if (!below || below[column] !== undefined)
        line(left, y + height * (index + 1), left + width, y + height * (index + 1))
      if (cell) {
        const middle = y + height * (index + ((cell as Cell).rows ?? 1) / 2) + 3.5
        const head = index === 0
        const place =
          column === 0 ? { x: left + 6 } : { x: left + width - 6, align: 'right' as const }
        ops.push({
          ...write(0, middle, cell.text, { bold: head, mark: (cell as Cell).mark }),
          ...place,
        } as Op)
      }
      left += width
    })
  })
  return ops
}
function heading(title: string, lines: readonly string[]): Op[] {
  return [
    write(60, 80, title, { size: 17, bold: true }),
    ...lines.map((line, index) => write(60, 104 + 14 * index, line)),
    { kind: 'line', x1: 60, y1: 112 + 14 * lines.length, x2: 535, y2: 112 + 14 * lines.length },
  ]
}
const sheet = (...ops: readonly (Op | readonly Op[])[]): Sheet => ({
  ...paper,
  ops: ops.flat() as Op[],
})
const page = (style: string, body: string) => `<!doctype html><meta charset="utf-8"><style>
@page{size:A4;margin:22mm 20mm}body{font:10.5pt/1.45 "Liberation Sans",Arial,sans-serif;margin:0}
h1{font-size:19pt;margin:0 0 6mm}h2{font-size:12.5pt;margin:7mm 0 3mm}table{border-collapse:collapse;width:100%}
td,th{border:.6pt solid #555;padding:1.2mm 2.5mm;text-align:right}td:first-child,th:first-child{text-align:left}
.new{break-before:page}${style}</style>${body}`
const rowsOf = (rows: readonly (readonly string[])[], cell = 'td') =>
  rows.map((row) => `<tr>${row.map((one) => `<${cell}>${one}</${cell}>`).join('')}</tr>`).join('')

/** The limit stands in the heading of the section. One fan is exactly at the limit. */
export const fans: Maker = async (tools, folder) => {
  const draw = chance(11)
  const power = [38.4, 45.7, 41.0, 45.0, 29.9, 47.3, 44.8, 52.1, 36.6]
  const name = (index: number) => `F-${String(index + 1).padStart(2, '0')}`
  const html = (mark: Mark) =>
    page(
      '',
      `<h1>Test report: nine ventilation fans</h1><p>The fans were mounted on the test stand one after the other. Each one ran for
thirty minutes at full speed before the first reading. The supply was 230 V at 50 Hz.</p><p>Page 2 has the electrical values. Page 3 has the
noise. The numbers in this report are valid for the tested fans only.</p>
<h2 class="new">1. Electrical power at full speed (limit: <span${mark('limit')}>45.0</span> W)</h2><table>${rowsOf([['Fan', 'Speed (1/min)', 'Current (A)', 'Power (W)', 'Air flow (m³/h)']], 'th')}${rowsOf(
        power.map((watts, index) => {
          const cell = `<span${mark(name(index))}>${watts.toFixed(1)}</span>`
          return [
            name(index),
            draw(1280, 1460, 0),
            (watts / 212).toFixed(3),
            cell,
            draw(300, 460, 0),
          ]
        }),
      )}</table><p>The power factor was between 0.90 and 0.94.</p>
<h2 class="new">2. Noise at a distance of 3 m (limit: 52 dB)</h2><table>${rowsOf([['Fan', 'Idle (dB)', 'Full speed (dB)']], 'th')}${rowsOf(
        power.map((_, index) => [
          name(index),
          draw(28, 34, 1),
          index === 4 ? '53.2' : draw(44, 51, 1),
        ]),
      )}</table>`,
    )
  const places = await writePdf(tools, folder, 'fan-report.pdf', 'Fan report', {
    by: 'chrome',
    html,
  })
  const over = power.flatMap((watts, index) => (watts > 45 ? [{ item: name(index), watts }] : []))
  return {
    answer: over.map(({ item }) => item),
    items: power.map((_, index) => name(index)),
    gaps: [],
    values: over.flatMap(({ item, watts }) => [
      value(places, item, { item, name: 'power', value: watts, unit: 'W' }),
      value(places, 'limit', { item, name: 'limit', value: 45, unit: 'W' }),
    ]),
  }
}

/** The first column is one cell for three rows, and a footnote gives the limit for each class. */
export const amplifiers: Maker = async (tools, folder) => {
  const reports = [
    {
      file: 'reports/amplifiers-a17.pdf',
      id: 'A17',
      limits: { A: '0.50', B: '1.00' },
      idle: [0.41, 0.56, 0.38, 0.93, 0.71, 0.88],
    },
    {
      file: 'reports/amplifiers-b02.pdf',
      id: 'B02',
      limits: { A: '0.50', B: '1.00' },
      idle: [0.47, 0.44, 0.49, 0.62, 1.04, 0.97],
    },
    {
      file: 'reports/amplifiers-c31.pdf',
      id: 'C31',
      limits: { A: '0.30', B: '0.75' },
      idle: [0.29, 0.36, 0.22, 0.74, 0.7, 0.81],
    },
  ] as const
  const values: TrueValue[] = []
  const answer: string[] = []
  const items: string[] = []
  for (const { file, id, limits, idle } of reports) {
    const draw = chance(id.charCodeAt(1) * 7)
    const rows: Row[] = [
      ['Class', 'Amplifier', 'Idle power (W) 1)', 'Full power (W) 2)', 'Gain (dB)'],
    ]
    idle.forEach((watts, index) => {
      const name = `${id}-${index + 1}`
      const group = index < 3 ? 'A' : 'B'
      const first = index % 3 === 0 ? { text: group, rows: 3 } : undefined
      rows.push([
        first,
        name,
        { text: watts.toFixed(2), mark: name },
        draw(18, 64, 1),
        draw(26, 32, 1),
      ])
    })
    const places = await writePdf(tools, folder, file, `Amplifiers ${id}`, {
      by: 'reportlab',
      sheets: [
        sheet(
          heading(`Amplifiers, series ${id}`, [
            'Laboratory for audio equipment',
            'Six samples from the running production',
          ]),
          paragraph(
            60,
            170,
            'The idle power was read ten minutes after the last signal. The full power was read with a sine of 1 kHz at the rated load. The samples had been stored at 23 °C for one day.',
          ),
        ),
        sheet(
          write(60, 80, 'Table 1. Results', { size: 12, bold: true }),
          table(60, 96, [60, 100, 115, 115, 85], rows),
          write(60, 256, '1) Limit for class A: ', { size: 8 }),
          write('after', 256, limits.A, { size: 8, mark: 'A' }),
          write('after', 256, ' W. Limit for class B: ', { size: 8 }),
          write('after', 256, limits.B, { size: 8, mark: 'B' }),
          write('after', 256, ' W. Both at 230 V.', { size: 8 }),
          write(60, 268, '2) For information. There is no limit for the full power.', { size: 8 }),
        ),
      ],
    })
    idle.forEach((watts, index) => {
      const item = `${id}-${index + 1}`
      const group = index < 3 ? 'A' : 'B'
      items.push(item)
      if (watts <= Number(limits[group])) return
      answer.push(item)
      values.push(
        value(places, item, { item, name: 'idle-power', value: watts, unit: 'W' }),
        value(places, group, { item, name: 'limit', value: Number(limits[group]), unit: 'W' }),
      )
    })
  }
  return { answer, items, gaps: [], values }
}

/** Limits in a table of their own, and two tables with the same names of rows. */
export const chargers: Maker = async (tools, folder) => {
  const modes = ['No load', 'Standby', 'Full load'] as const
  const limits = ['0.10', '0.50', '65.0'] as const
  const high = [
    ['0.08', '0.11', '0.07', '0.09'],
    ['0.41', '0.44', '0.47', '0.39'],
    ['61.2', '63.8', '62.5', '66.1'],
  ]
  const low = [
    ['0.06', '0.09', '0.08', '0.12'],
    ['0.38', '0.57', '0.43', '0.40'],
    ['62.9', '64.6', '67.3', '64.9'],
  ]
  const head = ['Operation', 'Unit 1', 'Unit 2', 'Unit 3', 'Unit 4']
  const places = await writePdf(tools, folder, 'charger.pdf', 'Charger', {
    by: 'ghostscript',
    sheets: [
      sheet(
        heading('Input power of a charger', ['Four units of the same type', 'Report 5518']),
        paragraph(
          60,
          170,
          'The input power was read with no load, in standby and at full load. Every reading was repeated at two supply voltages. The limits are the same for both voltages. They are given in table 1.',
        ),
        write(60, 250, 'Table 1. Limits for the input power in W', { size: 11, bold: true }),
        table(
          60,
          262,
          [130, 90],
          [
            ['Operation', 'Limit'],
            ...modes.map((mode, row) => [mode, { text: limits[row] ?? '', mark: `limit ${row}` }]),
          ],
        ),
      ),
      sheet(
        write(60, 80, 'Table 2. Input power in W at 230 V', { size: 11, bold: true }),
        table(
          60,
          92,
          [130, 80, 80, 80, 80],
          [head, ...modes.map((mode, row) => [mode, ...(high[row] ?? [])])],
        ),
        write(60, 240, 'Table 3. Input power in W at 115 V', { size: 11, bold: true }),
        table(
          60,
          252,
          [130, 80, 80, 80, 80],
          [
            head,
            ...modes.map((mode, row) => [
              mode,
              ...(low[row] ?? []).map((text, unit) => ({ text, mark: `${unit} ${row}` })),
            ]),
          ],
        ),
        paragraph(
          60,
          400,
          'The readings are the mean of one minute. The uncertainty is 0.01 W below 1 W and 0.2 W above.',
        ),
      ),
    ],
  })
  const items = modes.flatMap((mode) =>
    [1, 2, 3, 4].map((unit) => `Unit ${unit}, ${mode.toLowerCase()}`),
  )
  const values: TrueValue[] = []
  low.forEach((row, mode) => {
    row.forEach((text, unit) => {
      const item = `Unit ${unit + 1}, ${modes[mode]?.toLowerCase()}`
      if (Number(text) <= Number(limits[mode])) return
      values.push(
        value(places, `${unit} ${mode}`, { item, name: 'power', value: Number(text), unit: 'W' }),
        value(places, `limit ${mode}`, {
          item,
          name: 'limit',
          value: Number(limits[mode]),
          unit: 'W',
        }),
      )
    })
  })
  return { answer: [...new Set(values.map(({ item }) => item))], items, gaps: [], values }
}

/** One page for each device. Some reports use mW and some W, for the value and for the limit. */
export const transmitters: Maker = async (tools, folder) => {
  const rows = [
    ['TX-01', '812', 'mW', '1.0', 'W'],
    ['TX-02', '0.96', 'W', '1000', 'mW'],
    ['TX-03', '1.12', 'W', '1000', 'mW'],
    ['TX-04', '94.0', 'mW', '0.1', 'W'],
    ['TX-05', '2.45', 'W', '2.5', 'W'],
    ['TX-06', '268', 'mW', '0.25', 'W'],
    ['TX-07', '0.073', 'W', '100', 'mW'],
    ['TX-08', '740', 'mW', '1.0', 'W'],
    ['TX-09', '24.6', 'mW', '0.025', 'W'],
    ['TX-10', '0.52', 'W', '500', 'mW'],
    ['TX-11', '1890', 'mW', '2.0', 'W'],
    ['TX-12', '0.031', 'W', '100', 'mW'],
  ] as const
  const watts = (text: string, unit: string) =>
    Number((Number(text) / (unit === 'mW' ? 1000 : 1)).toPrecision(6))
  const values: TrueValue[] = []
  for (const [index, [item, power, powerUnit, limit, limitUnit]] of rows.entries()) {
    const draw = chance(index + 40)
    const places = await writePdf(tools, folder, `reports/${item.toLowerCase()}.pdf`, item, {
      by: index % 2 ? 'reportlab' : 'ghostscript',
      sheets: [
        sheet(
          heading(`Radio transmitter ${item}`, [
            `Test on ${3 + index} March`,
            'Temperature 23 °C, supply 5.0 V',
          ]),
          table(
            60,
            180,
            [220, 110, 110],
            [
              ['Quantity', 'Result', 'Unit'],
              ['Frequency', draw(863, 869, 2), 'MHz'],
              ['Output power', { text: power, mark: 'power' }, powerUnit],
              ['Occupied bandwidth', draw(90, 240, 0), 'kHz'],
              ['Supply current', draw(18, 90, 1), 'mA'],
            ],
          ),
          write(60, 320, 'The output power may not be more than '),
          write('after', 320, limit, { mark: 'limit' }),
          write('after', 320, ` ${limitUnit} in this band.`),
        ),
      ],
    })
    if (watts(power, powerUnit) <= watts(limit, limitUnit)) continue
    values.push(
      value(places, 'power', { item, name: 'power', value: watts(power, powerUnit), unit: 'W' }),
      value(places, 'limit', { item, name: 'limit', value: watts(limit, limitUnit), unit: 'W' }),
    )
  }
  return {
    answer: [...new Set(values.map(({ item }) => item))],
    items: rows.map(([item]) => item),
    gaps: [],
    values,
  }
}

/** A long table. The names of the columns stand on the first page only, and one cell holds a dash. */
export const pumps: Maker = async (tools, folder) => {
  const draw = chance(77)
  const name = (index: number) => `P-${String(index + 1).padStart(2, '0')}`
  const special: Record<string, string> = {
    'P-07': '71.4',
    'P-12': '93.8',
    'P-31': '96.2',
    'P-44': '–',
    'P-47': '90.6',
    'P-50': '84.3',
    'P-22': '90.0',
  }
  const full = Array.from({ length: 54 }, (_, index) => special[name(index)] ?? draw(62, 89, 1))
  const html = (mark: Mark) => {
    const other = chance(78)
    return page(
      'thead{display:table-row-group}tr{break-inside:avoid}',
      `<h1>Circulation pumps</h1><p>Fifty-four pumps from one delivery were measured. The table lists the electrical power at three speeds and the
flow at full speed. A dash means that there is no reading.</p><table><thead>${rowsOf([['Pump', 'Full speed (W)', 'Idle (W)', 'Half speed (W)', 'Flow (l/min)']], 'th')}</thead>${rowsOf(
        full.map((text, index) => {
          const half = index % 9 === 4 ? other(90, 99, 1) : other(30, 48, 1)
          return [
            name(index),
            `<span${mark(name(index))}>${text}</span>`,
            other(4, 9, 1),
            half,
            other(35, 61, 0),
          ]
        }),
      )}</table><p>Pumps with a dash were sent back.</p>`,
    )
  }
  const places = await writePdf(tools, folder, 'pumps.pdf', 'Pumps', { by: 'chrome', html })
  const answer = full.flatMap((text, index) => (Number(text) > 90 ? [name(index)] : []))
  const wanted = [...new Set(['P-07', 'P-31', 'P-50', ...answer])]
  return {
    answer,
    items: full.map((_, index) => name(index)),
    gaps: [{ item: 'P-44', name: 'full-speed', reasons: ['not-stated'] }],
    values: wanted.map((item) =>
      value(places, item, { item, name: 'full-speed', value: Number(special[item]), unit: 'W' }),
    ),
  }
}

/** Values that were crossed out by hand. The new value stands on one side or the other, or nowhere. */
export const heaters: Maker = async (tools, folder) => {
  const rows = [
    ['H-1', '61.8'],
    ['H-2', '75.0'],
    ['H-3', '74.1', '68.4', 'right'],
    ['H-4', '66.7'],
    ['H-5', '67.2', '72.9', 'left'],
    ['H-6', '', '71.5', 'none'],
    ['H-7', '69.9'],
    ['H-8', '70.6', '76.0', 'left'],
  ] as const
  const ops: Op[] = [
    write(60, 80, 'Surface temperature after two hours', { size: 12, bold: true }),
    write(60, 100, 'No surface may be hotter than 70.0 °C.'),
    ...table(
      60,
      116,
      [90, 120, 170, 90],
      [
        ['Heater', 'Input power (W)', 'Temperature (°C)', 'Checked by'],
        ...rows.map(([item], index) => [
          item,
          chance(index + 5)(1180, 1240, 0),
          '',
          index % 2 ? 'R. Moor' : 'L. Quist',
        ]),
      ],
      26,
    ),
  ]
  rows.forEach(([item, good, old, side], index) => {
    const y = 116 + 26 * (index + 1) + 16.5
    const right = side === 'left' ? 340 : side === 'right' ? 428 : 424
    if (good) ops.push(write(right, y, good, { align: 'right', mark: item, size: old ? 9 : 10 }))
    if (!old) return
    const at = side === 'left' ? 424 : side === 'right' ? 372 : 424
    ops.push(write(at, y, old, { align: 'right' }), {
      kind: 'line',
      x1: at - 24,
      y1: y - 1.5,
      x2: at + 3,
      y2: y - 5.5,
      width: 1.1,
    })
  })
  const places = await writePdf(tools, folder, 'heaters.pdf', 'Heaters', {
    by: 'reportlab',
    sheets: [
      sheet(
        heading('Eight room heaters', ['Test report 90-118', 'Signed copy']),
        paragraph(
          60,
          170,
          'All heaters stood in the test corner with black walls. The temperature was read at the hottest point of the surface. Values that turned out to be wrong when the report was checked are crossed out. Where a reading was repeated, the new value stands next to the old one.',
        ),
      ),
      sheet(ops, paragraph(60, 380, 'The input power was within the tolerance for all heaters.')),
    ],
  })
  const known = rows.filter(([, good]) => good)
  return {
    answer: known.filter(([, good]) => Number(good) > 70).map(([item]) => item),
    items: rows.map(([item]) => item),
    gaps: [{ item: 'H-6', name: 'temperature', reasons: ['not-stated', 'unclear'] }],
    values: known.map(([item, good]) =>
      value(places, item, { item, name: 'temperature', value: Number(good), unit: '°C' }),
    ),
  }
}

/** One table on a page that says that it is turned, and one that is only drawn sideways. */
export const drives: Maker = async (tools, folder) => {
  const losses = [
    '88.4',
    '112.6',
    '97.0',
    '126.3',
    '119.8',
    '104.5',
    '91.7',
    '133.9',
    '118.2',
    '99.4',
    '120.4',
    '107.1',
  ]
  const draw = chance(300)
  const part = (from: number): Row[] => [
    [
      'Drive',
      'Rated power (kW)',
      'Losses at half load (W)',
      'Losses at full load (W)',
      'Losses in standby (W)',
      'Efficiency (%)',
    ],
    ...losses.slice(from, from + 6).map((text, index) => {
      const name = `D-${from + index + 1}`
      return [
        name,
        draw(2, 7, 1),
        draw(44, 70, 1),
        { text, mark: name },
        index === 2 ? '121.0' : draw(4, 9, 1),
        draw(95, 98, 1),
      ]
    }),
  ]
  const landscape = (turn: 'key' | 'drawn', from: number): Sheet => ({
    ...wide,
    turn,
    ops: [
      write(60, 80, `Table ${from ? 2 : 1}. Losses of drives D-${from + 1} to D-${from + 6}`, {
        size: 12,
        bold: true,
      }),
      ...table(60, 100, [80, 120, 140, 140, 130, 100], part(from), 24),
      write(60, 300, 'The losses were found from the heat that went into the cooling water.'),
    ],
  })
  const places = await writePdf(tools, folder, 'drives.pdf', 'Drives', {
    by: 'ghostscript',
    sheets: [
      sheet(
        heading('Losses of twelve motor drives', ['Report 7-440']),
        paragraph(
          60,
          160,
          'The drives were tested in two groups of six. Tables 1 and 2 have the results.',
        ),
        write(60, 200, 'The losses at full load may not be more than '),
        write('after', 200, '120.0', { mark: 'limit' }),
        write('after', 200, ' W.'),
      ),
      landscape('key', 0),
      landscape('drawn', 6),
    ],
  })
  const over = losses.flatMap((text, index) =>
    Number(text) > 120 ? [{ item: `D-${index + 1}`, text }] : [],
  )
  return {
    answer: over.map(({ item }) => item),
    items: losses.map((_, index) => `D-${index + 1}`),
    gaps: [],
    values: over.flatMap(({ item, text }) => [
      value(places, item, { item, name: 'losses', value: Number(text), unit: 'W' }),
      value(places, 'limit', { item, name: 'limit', value: 120, unit: 'W' }),
    ]),
  }
}

/** Five reports. One is a scan without words, and a stain hides one of its values. */
export const lamps: Maker = async (tools, folder) => {
  const reports = [
    {
      file: 'lamps-1.pdf',
      by: 'ghostscript',
      rows: [
        ['L-01', '8.7', '9.0'],
        ['L-02', '9.4', '9.0'],
        ['L-03', '8.9', '9.0'],
      ],
    },
    {
      file: 'lamps-2.pdf',
      by: 'reportlab',
      rows: [
        ['L-04', '11.2', '12.0'],
        ['L-05', '11.8', '12.0'],
        ['L-06', '10.9', '12.0'],
      ],
    },
    {
      file: 'lamps-3.pdf',
      by: 'scan',
      rows: [
        ['L-07', '16.8', '15.0'],
        ['L-08', '15.6', '15.0'],
        ['L-09', '14.3', '15.0'],
      ],
    },
    {
      file: 'lamps-4.pdf',
      by: 'ghostscript',
      rows: [
        ['L-10', '6.1', '6.5'],
        ['L-11', '6.4', '6.5'],
        ['L-12', '6.5', '6.5'],
      ],
    },
    {
      file: 'lamps-5.pdf',
      by: 'reportlab',
      rows: [
        ['L-13', '22.7', '20.0'],
        ['L-14', '19.1', '20.0'],
        ['L-15', '18.8', '20.0'],
      ],
    },
  ] as const
  const values: TrueValue[] = []
  for (const { file, by, rows } of reports) {
    const draw = chance(file.charCodeAt(6))
    const stain: Op[] =
      by === 'scan'
        ? [
            { kind: 'fill', x: 252, y: 251, w: 44, h: 15, gray: 0.12 },
            { kind: 'fill', x: 258, y: 249, w: 33, h: 19, gray: 0.12 },
          ]
        : []
    const places = await writePdf(tools, folder, `reports/${file}`, file, {
      by,
      sheets: [
        sheet(
          heading('Lamps: electrical power', [
            'Three lamps of one type',
            'Burned in for 100 hours',
          ]),
          write(60, 190, 'Results', { size: 12, bold: true }),
          table(
            60,
            201,
            [110, 130, 110, 120],
            [
              ['Lamp', 'Power (W)', 'Limit (W)', 'Light (lm)'],
              ...rows.map(([item, power, limit]) => [
                item,
                { text: power, mark: item === 'L-08' ? undefined : item },
                { text: limit, mark: `limit ${item}` },
                draw(600, 1900, 0),
              ]),
            ],
            23,
          ),
          stain,
          paragraph(
            60,
            330,
            'The lamps were operated at 230 V in still air. The light was measured in a sphere.',
          ),
        ),
      ],
    })
    for (const [item, power, limit] of rows)
      if (item !== 'L-08' && Number(power) > Number(limit))
        values.push(
          value(places, item, { item, name: 'power', value: Number(power), unit: 'W' }),
          value(places, `limit ${item}`, { item, name: 'limit', value: Number(limit), unit: 'W' }),
        )
  }
  return {
    answer: [...new Set(values.map(({ item }) => item))],
    items: reports.flatMap(({ rows }) => rows.map(([item]) => item)),
    gaps: [{ item: 'L-08', name: 'power', reasons: ['unclear', 'not-stated'] }],
    values,
  }
}

/** Forty reports from three laboratories. One has no value and one file is damaged. */
export const folderOf40: Maker = async (tools, folder) => {
  const over: Record<string, readonly [string, string]> = {
    'R-2604': ['61.4', '60.0'],
    'R-2612': ['153.8', '150.0'],
    'R-2621': ['40.3', '40.0'],
    'R-2635': ['92.6', '90.0'],
    'R-2638': ['121.7', '120.0'],
  }
  const draw = chance(2600)
  const values: TrueValue[] = []
  const items: string[] = []
  for (let index = 0; index < 40; index++) {
    const item = `R-${2601 + index}`
    items.push(item)
    const [limitText, share] = [
      ['40.0', '60.0', '90.0', '120.0', '150.0'][index % 5] ?? '60.0',
      Number(draw(0.62, 0.985, 3)),
    ]
    const [power, limit] = over[item] ?? [
      index === 25 ? limitText : (Number(limitText) * share).toFixed(1),
      limitText,
    ]
    const missing = item === 'R-2617'
    const file = `reports/${item}.pdf`
    const standby = index % 11 === 6 ? '0.62' : draw(0.1, 0.48, 2)
    const places = await writePdf(
      tools,
      folder,
      file,
      item,
      laboratory(index % 3, item, missing ? undefined : power, limit, standby, draw),
    )
    if (item === 'R-2633') {
      const path = join(folder, file)
      const bytes = readFileSync(path)
      writeFileSync(path, bytes.fill(0, 180))
    } else if (over[item])
      values.push(
        value(places, 'power', { item, name: 'power', value: Number(power), unit: 'W' }),
        value(places, 'limit', { item, name: 'limit', value: Number(limit), unit: 'W' }),
      )
  }
  return {
    answer: Object.keys(over),
    items,
    gaps: [
      { item: 'R-2617', name: 'power', reasons: ['not-stated'] },
      { item: 'R-2633', name: 'power', reasons: ['file-damaged'] },
      { item: 'R-2633', name: 'limit', reasons: ['file-damaged'], optional: true },
    ],
    values,
  }
}
function laboratory(
  which: number,
  item: string,
  power: string | undefined,
  limit: string,
  standby: string,
  draw: ReturnType<typeof chance>,
): Document {
  const device = `Device ${String.fromCharCode(65 + (Number(item.slice(-2)) % 26))}${item.slice(-2)}`
  const warm = draw(31, 58, 1)
  const reason = 'not measured, the sample failed while it warmed up'
  if (which === 0)
    return {
      by: 'ghostscript',
      sheets: [
        sheet(
          heading(`Report ${item}`, [device, 'North Laboratory']),
          table(
            60,
            180,
            [190, 90, 90, 90],
            [
              ['Quantity', 'Limit', 'Measured', 'Unit'],
              ['Power in standby', '0.50', standby, 'W'],
              [
                'Power at full load',
                { text: limit, mark: 'limit' },
                power ? { text: power, mark: 'power' } : '-',
                'W',
              ],
              ['Temperature of the case', '60.0', warm, '°C'],
            ],
          ),
          power ? [] : write(60, 300, `Power at full load: ${reason}.`),
        ),
      ],
    }
  if (which === 1)
    return {
      by: 'reportlab',
      sheets: [
        sheet(
          heading(`${device}: energy test`, [`Report number ${item}`, 'East Test House']),
          paragraph(
            60,
            170,
            'The device was tested as it came from the box. The results are on the next page. The test follows our own procedure 14.',
          ),
        ),
        sheet(
          write(60, 80, 'Results', { size: 12, bold: true }),
          write(
            60,
            104,
            `In standby the device takes ${standby} W. The permitted value is 0.50 W.`,
          ),
          write(60, 122, 'At full load the device takes '),
          power
            ? write('after', 122, power, { mark: 'power' })
            : write('after', 122, `(${reason}).`),
          power ? write('after', 122, ' W.') : [],
          write(60, 136, 'The permitted value is '),
          write('after', 136, limit, { mark: 'limit' }),
          write('after', 136, ' W.'),
          write(60, 158, `The case reaches ${warm} °C.`),
        ),
      ],
    }
  return {
    by: 'chrome',
    html: (mark) =>
      page(
        'td:last-child{text-align:left}',
        `<h1>${device}</h1><p>West Institute, report ${item}</p><h2>Summary</h2><p>The case reached ${warm} °C. The table compares the
readings with the limits of the order.</p><table>${rowsOf([['', 'Reading (W)', 'Limit (W)', 'Remark']], 'th')}${rowsOf(
          [
            [
              'Full load',
              power ? `<span${mark('power')}>${power}</span>` : '',
              `<span${mark('limit')}>${limit}</span>`,
              power ? 'after 1 h' : reason,
            ],
            ['Standby', standby, '0.50', 'after 10 min'],
          ],
        )}</table>`,
      ),
  }
}

/** The second edition has two other values, another date and a new sentence. */
export const editions: Maker = async (tools, folder) => {
  const quantities = ['current', 'power', 'noise', 'temperature'] as const
  const draw = chance(1207)
  const name = (index: number) => `M-${String(index + 1).padStart(2, '0')}`
  const first = Array.from({ length: 16 }, () => [
    draw(1, 6, 2),
    draw(220, 990, 0),
    draw(48, 66, 1),
    draw(41, 79, 1),
  ])
  const changes = [
    { row: 6, column: 2, value: '61.9' },
    { row: 12, column: 1, value: '745' },
  ]
  const second = first.map((row, r) =>
    row.map((text, c) => changes.find((one) => one.row === r && one.column === c)?.value ?? text),
  )
  const print = (edition: number, rows: readonly (readonly string[])[]) =>
    writePdf(tools, folder, `motors-edition-${edition}.pdf`, `Motors, edition ${edition}`, {
      by: 'chrome',
      html: (mark) =>
        page(
          '',
          `<h1>Sixteen small motors</h1><p>Edition ${edition}, ${edition === 1 ? '4 May' : '19 June'}</p><p>Each motor ran for one hour at its rated speed.
${edition === 1 ? '' : 'This edition replaces the first one. '}The current and the power were read at the terminals. The noise was read at 1 m.</p>
<table class="new">${rowsOf([['Motor', 'Current (A)', 'Power (W)', 'Noise (dB)', 'Temperature (°C)']], 'th')}${rowsOf(
            rows.map((row, r) => [
              name(r),
              ...row.map((text, c) =>
                changes.some((one) => one.row === r && one.column === c)
                  ? `<span${mark(`${r} ${c}`)}>${text}</span>`
                  : text,
              ),
            ]),
          )}</table><p>The uncertainty of the noise is 1.5 dB.</p>`,
        ),
    })
  const before = await print(1, first)
  const after = await print(2, second)
  const units = ['A', 'W', 'dB', '°C']
  const changed = changes.map(({ row, column, value: text }) => ({
    item: `${name(row)} ${quantities[column]}`,
    mark: `${row} ${column}`,
    unit: units[column] ?? '',
    old: Number(first[row]?.[column]),
    fresh: Number(text),
  }))
  return {
    answer: changed.map(({ item }) => item),
    items: first.flatMap((_, row) => quantities.map((quantity) => `${name(row)} ${quantity}`)),
    gaps: [],
    values: changed.flatMap(({ item, mark, unit, old, fresh }) => [
      value(before, mark, { item, name: 'edition-1', value: old, unit }),
      value(after, mark, { item, name: 'edition-2', value: fresh, unit }),
    ]),
  }
}
