import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { TrueGap, TrueValue } from '../truth.ts'
import { type Op, print } from './document.ts'
import { type Maker, table } from './reports.ts'
import { line, reports, series, sheet, text } from './series.ts'

export const standby: Maker = async (tools, folder) => {
  mkdirSync(join(folder, 'reports'))
  const jobs = []
  const { draw, shuffle, code } = series(778)
  const absent: { item: string; name: string }[] = []
  const values: TrueValue[] = [],
    gaps: TrueGap[] = [],
    items: string[] = [],
    answer: string[] = []
  for (const index of shuffle(Array.from({ length: 120 }, (_, i) => i))) {
    const base = `${code()}.pdf`
    const file = `reports/${base}`
    const merged = index < 60
    const units = merged ? shuffle(['Unit 1', 'Unit 2', 'Unit 3']) : ['Measured']
    const loads = merged ? ['Low', 'Medium', 'High'] : ['']
    const columns = shuffle([...units, 'Limit'])
    const order = columns.filter((column) => column !== 'Limit')
    const rows: Parameters<typeof table>[3][number][] = [
      ['Test (W)', ...(merged ? ['Load'] : []), ...columns],
    ]
    const readings: { item: string; max: string; reading: string }[] = []
    const blank = draw(loads.length * units.length)
    for (const mode of shuffle(['Standby', 'Idle', 'Full load'])) {
      const limit =
        mode === 'Standby' ? 550 + draw(280) : mode === 'Idle' ? 1200 + draw(400) : 4100 + draw(500)
      for (const [row, load] of loads.entries()) {
        const cells = columns.map((column) => {
          const max = (limit / 100).toFixed(2)
          if (column === 'Limit') return row ? undefined : { text: max, rows: loads.length }
          const item = merged ? `${base}/${load}/${column}` : base
          const power = limit + draw(92) - 81
          const reading = (power / 100).toFixed(2)
          if (mode !== 'Standby') return reading
          items.push(item)
          if (index % 16 === 2 && row * units.length + order.indexOf(column) === blank) {
            absent.push({ item, name: 'power' })
            gaps.push({ item: base, name: 'power', reasons: ['not-stated'] })
            return ''
          }
          if (power <= limit) return reading
          answer.push(item)
          readings.push({ item, max, reading })
          return { text: reading, mark: item }
        })
        rows.push([
          row ? undefined : { text: `${mode} power`, rows: loads.length },
          ...(merged ? [load] : []),
          ...cells,
        ])
      }
    }
    const ops = [
      text(50, 68, 'Power consumption', 19, true),
      text(50, 105, `Bench ${1 + draw(9)}    /    Sample A-${code()}`),
      text(50, 133, 'Readings averaged over five minutes at 230 V. All powers in watts.'),
      ...table(50, 165, merged ? [120, 77, 76, 76, 76, 76] : [185, 150, 155], rows, 26),
    ]
    jobs.push({ out: join(folder, file), title: 'Consumption', sheets: [sheet(ops)] })
    for (const { item, max, reading } of readings) {
      const op = ops.find((t) => t.kind === 'text' && t.mark === item)
      if (op?.kind !== 'text' || typeof op.x !== 'number' || op.align !== 'right')
        throw new Error('Missing reading')
      // Helvetica uses 556 units for each digit and 278 for the decimal point.
      const width = (reading.length - 0.5) * 0.556 * op.size
      values.push(
        {
          item,
          name: 'power',
          value: reading,
          decimal: true,
          unit: 'W',
          places: [
            {
              file,
              page: 1,
              box: [(op.x - width) / 600, (op.y - 7.2) / 800, op.x / 600, op.y / 800],
            },
          ],
        },
        {
          item,
          name: 'limit',
          value: max,
          decimal: true,
          unit: 'W',
          source: { file, page: 1 },
          places: [],
        },
      )
    }
  }
  reports(tools, jobs)
  return { items, answer, gaps, values, absent }
}

const labs = [
  ['Weston', 'Standby', 'Idle', 'Full load'],
  ['Ash Hill', 'Sleep', 'Ready', 'Maximum load'],
  ['North Quay', 'Stand-by', 'On without load', 'Rated load'],
  ['Lake Road', 'Waiting', 'Running idle', 'At capacity'],
] as const
export const fourLabs: Maker = async (tools, folder) => {
  mkdirSync(join(folder, 'reports'))
  const { draw, shuffle, code } = series(975)
  const values: TrueValue[] = [],
    items: string[] = []
  const jobs = []
  for (const [lab, [name, ...names]] of labs.entries()) {
    for (let i = 0; i < 15; i++) {
      const file = `reports/${code()}.pdf`,
        device = `D-${code()}`
      const unit = lab === 1 || lab === 3 ? 'mW' : 'W'
      const show = (mw: number) => (unit === 'W' ? (mw / 1000).toFixed(3) : String(mw))
      const tests = shuffle(
        names.map((label, index) => {
          const item = `${device} ${['standby', 'idle', 'full'][index]}`
          items.push(item)
          const max = [800, 4200, 19500][index] ?? 0
          const limit = max + draw(200)
          const excess = draw(15) === 0 ? 0 : draw(300) - 231
          if (excess > 0)
            values.push({
              item,
              name: 'excess',
              value: excess / 1000,
              unit: 'W',
              source: { file, page: 1 },
              places: [],
            })
          return { label, reading: show(limit + excess), limit: show(limit) }
        }),
      )
      const title = `${name} Laboratory`
      const out = join(folder, file)
      if (lab === 0 || lab === 2) {
        const rows =
          lab === 0
            ? [
                ['Condition', 'Power (W)', 'Maximum (W)'],
                ...tests.map((t) => [t.label, t.reading, t.limit]),
              ]
            : [
                ['Setting', 'Unit', 'Reading'],
                ...tests.map((t) => [`${t.label} (max ${t.limit})`, unit, t.reading]),
              ]
        jobs.push({
          out,
          title,
          sheets: [
            sheet([
              text(54, 75, title, 18, true),
              text(54, 115, `Equipment ${device}    /    Input power`),
              ...table(54, 155, [218, 125, 130], rows, 30),
            ]),
          ],
        })
      } else {
        const cell = (v: string) => `<td>${v} ${unit}</td>`
        const rows =
          lab === 1
            ? `<tr><th>Test</th>${tests.map((t) => `<th>${t.label}</th>`).join('')}</tr>
          <tr><th>Draw</th>${tests.map((t) => cell(t.reading)).join('')}</tr>
          <tr><th>Ceiling</th>${tests.map((t) => cell(t.limit)).join('')}</tr>`
            : `<tr><th>Mode</th><th>Observed</th></tr>${tests.map((t) => `<tr><td>${t.label}</td><td>${t.reading}</td></tr>`).join('')}`
        const note =
          lab === 3
            ? `<p>* Maximum permitted draw (mW)</p>${shuffle(tests)
                .map((t) => `<p>${t.label} &nbsp; ${t.limit}</p>`)
                .join('')}`
            : ''
        await print(
          tools.browser,
          `<!DOCTYPE html><style>@page{size:A4;margin:23mm}body{font:12pt "Liberation ${draw(2) ? 'Serif' : 'Sans'}"}td,th{padding:11px;border-bottom:1px solid #777}</style><h1>${title}</h1><h3>Device ${device}</h3>Power consumption ${lab === 3 ? 'in mW *' : ''}<table>${rows}</table>${note}`,
          out,
        )
      }
    }
  }
  reports(tools, jobs)
  return { items, values, answer: values.map((v) => v.item), gaps: [] }
}

export const corrected: Maker = async (tools, folder) => {
  mkdirSync(join(folder, 'reports'))
  const { draw, code, shuffle } = series(171)
  const values: TrueValue[] = [],
    items: string[] = [],
    answer: string[] = []
  const jobs = []
  for (const index of shuffle(Array.from({ length: 40 }, (_, i) => i))) {
    const item = `R-${code()}`,
      file = `reports/${code()}.pdf`
    items.push(item)
    const change = index < 12,
      old = 231 + draw(540)
    const final = change ? old + (draw(2) ? 1 : -1) * (1 + draw(81)) : old
    const add = (name: string, v: number) =>
      values.push({ item, name, value: v / 100, unit: 'A', source: { file, page: 1 }, places: [] })
    add('final', final)
    const ops: Op[] = [
      text(60, 64, `Cell test    /    ${item}`, 18, true),
      text(60, 110, 'Bench readings after 15 minutes. All currents in amperes.'),
    ]
    for (const [row, label] of shuffle([
      'Charge current',
      'Discharge current',
      'Leakage current',
    ]).entries()) {
      const y = 185 + 65 * row,
        asked = label === 'Discharge current'
      const before = asked ? old : 101 + draw(390)
      ops.push(
        line(60, y - 30, 540, y - 30),
        text(65, y, label),
        text(285, y, (before / 100).toFixed(2), 14),
      )
      if (asked ? change : draw(6) === 0) {
        if (asked) {
          answer.push(item)
          add('old', old)
        }
        const next = ((asked ? final : before + 12) / 100).toFixed(2)
        const kind = asked ? index % 3 : draw(3)
        if (kind === 2) {
          ops.push(
            { kind: 'fill', x: 280, y: y - 17, w: 50, h: 23, gray: 1 },
            text(286, y - 1, next, 15, true),
          )
        } else {
          if (kind === 0)
            ops.push(
              line(282, y - 1, 301, y - 7, 1.3),
              line(301, y - 7, 321, y - 9, 1.3),
              line(284, y - 4, 320, y - 12, 1),
            )
          else
            ops.push(
              text(282, y + 17, 'VOID', 12, true),
              line(282, y + 3, 320, y + 3, 2),
              line(282, y + 20, 320, y + 20, 2),
            )
          ops.push(text(380, y, next, 15, true))
        }
      }
    }
    jobs.push({ out: join(folder, file), title: 'Cell test', sheets: [sheet(ops)] })
  }
  reports(tools, jobs)
  const absent = items
    .filter((item) => !answer.includes(item))
    .map((item) => ({ item, name: 'old' }))
  return { items, answer, gaps: [], values, absent }
}
