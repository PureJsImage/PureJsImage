import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Case, Draft } from './practice.ts'
import { net, raman } from './read.ts'
import type { TaskId } from './tasks.ts'
import type { Truth } from './truth.ts'

export function mapAnswer(files: string, folder: string): Draft {
  const file = 'sample.wdf'
  const { width, height, spectrum, shifts } = raman(join(files, file))
  const hits = []
  let missing = 0
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const counts = spectrum(x, y)
      const b = net(shifts, counts, [1040, 1060], [1080, 1100])
      if (counts.some((v) => !Number.isFinite(v) || v >= 65535) || b <= 0) {
        missing++
        continue
      }
      const ratio = net(shifts, counts, [940, 960], [900, 920]) / b
      if (ratio > 1.5) hits.push({ x, y, ratio })
    }
  writeFileSync(
    join(folder, 'places.csv'),
    ['x,y,ratio', ...hits.map(({ x, y, ratio }) => [x, y, ratio].join(','))].join('\n'),
  )
  const values: Draft['values'] = [{ item: 'map', file, name: 'unusable', value: missing }]
  for (const { x, y, ratio } of hits.sort((a, b) => b.ratio - a.ratio).slice(0, 3)) {
    const table = `peak-${x}-${y}.csv`,
      counts = spectrum(x, y)
    writeFileSync(
      join(folder, table),
      ['shift,counts', ...shifts.map((shift, i) => [shift, counts[i]].join(','))].join('\n'),
    )
    values.push({ item: `${x},${y}`, file, name: 'spectrum', at: [x, y], table, value: ratio })
  }
  return { values, answer: ['places.csv'], gaps: [] }
}

function mapCases(truth: Truth): Case[] {
  const ratios = truth.ratios
  if (!ratios) throw new Error('Missing map')
  const changeRows = (change: (rows: string[]) => void) => (_: Draft, folder: string) => {
    const path = join(folder, 'places.csv')
    const rows = readFileSync(path, 'utf8').split('\n').slice(1)
    change(rows)
    writeFileSync(path, ['x,y,ratio', ...rows].join('\n'))
  }
  const extra = (missing: boolean) =>
    changeRows((rows) => {
      const index = ratios.values.findIndex((r) => (missing ? r === null : r !== null && r < 1.5))
      rows.push(`${index % ratios.width},${Math.floor(index / ratios.width)},1.61`)
    })
  return [
    {
      name: 'other order and precision',
      expected: 'right',
      change: changeRows((rows) => {
        rows.reverse()
        for (const [i, row] of rows.entries()) {
          const [x, y, r] = row.split(',')
          rows[i] = `${x},${y},${Number(r).toFixed(6)}`
        }
      }),
    },
    { name: 'missing place', expected: 'missing', change: changeRows((rows) => rows.pop()) },
    { name: 'below cutoff', expected: 'wrong-value', change: extra(false) },
    {
      name: 'wrong spectrum position',
      expected: 'wrong-place',
      change: (d) => {
        const v = d.values[1]
        if (v) v.at = [0, 0]
      },
    },
    { name: 'unusable place', expected: 'invented', change: extra(true) },
    {
      name: 'wrong ratio in middle',
      expected: 'wrong-value',
      change: changeRows((rows) => {
        const i = Math.floor(rows.length / 2)
        rows[i] = rows[i]?.replace(/[^,]+$/, '7.12') ?? ''
      }),
    },
    {
      name: 'wrong total',
      expected: 'wrong-value',
      change: (d) => {
        const v = d.values[0]
        if (v) v.value = 0
      },
    },
    {
      name: 'wrong spectrum',
      expected: 'no-evidence',
      change: (d) => {
        const v = d.values[1]
        if (v) v.table = d.values[2]?.table
      },
    },
    {
      name: 'duplicate place',
      expected: 'unreadable',
      change: changeRows((rows) => rows.push(rows[0] ?? '')),
    },
  ]
}

export function longerCases(id: TaskId, truth: Truth): Case[] {
  const empty: Case = {
    name: 'empty answer',
    expected: 'missing',
    change: (d) => {
      d.answer = []
      d.values = []
      d.gaps = []
    },
  }
  if (truth.ratios) return [...mapCases(truth), empty]
  const other = truth.items.find((item) => !truth.answer.includes(item))
  if (!other) throw new Error('Need an item outside the answer')
  const cases: Case[] = [
    {
      name: 'other order and spelling',
      expected: 'right',
      change: (d) => {
        d.answer.reverse()
        d.values.reverse()
        for (const v of d.values) {
          v.file = `./${v.file}`
          if (id === 'standby') v.value = Number(v.value)
        }
      },
    },
    {
      name: 'missing item',
      expected: 'missing',
      change: (d) => {
        const item = d.answer.pop()
        d.values = d.values.filter((v) => v.item !== item)
      },
    },
    {
      name: 'false item',
      expected: 'wrong-value',
      change: (d) => {
        d.answer.push(other)
      },
    },
    {
      name: 'wrong place',
      expected: 'wrong-place',
      change: (d) => {
        const v = d.values.find((v) => v.picture) ?? d.values[0]
        if (v) v.page = 101
      },
    },
    {
      name: 'invented value',
      expected: 'invented',
      change: (d) => {
        const v = d.values[0],
          gap = truth.absent?.[0] ?? d.gaps.shift()
        if (v)
          d.values.push({ ...v, item: gap?.item ?? 'X-999', name: gap?.name ?? v.name, value: 439 })
      },
    },
    {
      name: 'wrong reading',
      expected: 'wrong-value',
      change: (d) => {
        const v = d.values.find((v) => v.value !== undefined)
        if (v) v.value = 99999
      },
    },
    empty,
  ]
  if (truth.values.some((v) => v.places.length))
    cases.push({
      name: 'another picture',
      expected: 'no-evidence',
      change: (d) => {
        const pics = d.values.filter((v) => v.picture)
        const first = pics[0]
        if (first) first.picture = pics.at(-1)?.picture
      },
    })
  if (truth.gaps.length)
    cases.push({
      name: 'unreported gap',
      expected: 'missing',
      change: (d) => {
        d.gaps.pop()
      },
    })
  return cases
}
