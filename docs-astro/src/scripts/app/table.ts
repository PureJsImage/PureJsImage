// The numbers under the picture. A row and its object choose each other.
import { button, h } from './dom.ts'
import { count, plural, short, type Unit, unitFor, words } from './numbers.ts'
import type { Pixel } from './program.ts'
import type { Area, Column, TableData } from './protocol.ts'

export interface TableView {
  show(table: TableData | undefined): void
  /** Choose the smallest object at a place. */
  chooseAt(at: Pixel): void
  choose(row: number | undefined): void
  text(kind: 'csv' | 'json'): string
}

const portion = 200

/** The rectangle that each row describes. */
const places = ['x', 'y', 'width', 'height'] as const

export function areaOf({ columns }: TableData, row: number): Area | undefined {
  const [x, y, width, height] = places.map(
    (name) => columns.find((column) => column.name === name)?.values[row],
  )
  if (x === undefined || y === undefined || !width || !height) return undefined
  return { x, y, width, height }
}

/** The smallest rectangle around a place. */
export function rowAt(table: TableData, { x, y }: Pixel): number | undefined {
  let found: number | undefined
  let least = Number.POSITIVE_INFINITY
  for (let row = 0; row < table.rowCount; row++) {
    const area = areaOf(table, row)
    if (!area) return undefined
    const size = area.width * area.height
    if (
      size < least &&
      x >= area.x &&
      y >= area.y &&
      x < area.x + area.width &&
      y < area.y + area.height
    ) {
      found = row
      least = size
    }
  }
  return found
}

/** Lengths and areas in the unit of the file have this in front of their names. */
const real = /^physical(?=[A-Z])/u

/** The label first, then measured values such as heights, then real sizes, then pixels. */
export const inOrder = (columns: readonly Column[]): readonly Column[] => {
  const own = columns.filter(({ unit }) => unit && !/^(?:pixel|rad)/u.test(unit))
  const [sizes, values] = [true, false].map((size) =>
    own.filter(({ name }) => real.test(name) === size),
  )
  const label = columns.slice(0, columns[0]?.unit || !own.length ? 0 : 1)
  return [...new Set([...label, ...(values ?? []), ...(sizes ?? []), ...columns])]
}

const largest = ({ values }: Column) => {
  let most = 0
  for (const value of values) if (Math.abs(value) > most) most = Math.abs(value)
  return most
}

const cell = (value: number) =>
  Number.isNaN(value) || Number.isFinite(value) ? value : String(value)

/** Rows with their own units, for a spreadsheet or a program. */
export function tableText({ rowCount, columns }: TableData, kind: 'csv' | 'json') {
  const rows = Array.from({ length: rowCount }, (_, row) =>
    columns.map(({ values }) => cell(values[row] ?? Number.NaN)),
  )
  if (kind === 'json')
    return JSON.stringify(
      {
        columns: columns.map(({ name, unit }) => ({ name, ...(unit ? { unit } : {}) })),
        rows: rows.map((row) => Object.fromEntries(columns.map(({ name }, i) => [name, row[i]]))),
      },
      null,
      2,
    )
  const quoted = (text: string) => (/[",\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text)
  const head = columns.map(({ name, unit }) => quoted(unit ? `${name} (${unit})` : name))
  return [head, ...rows].map((row) => row.join(',')).join('\n')
}

export function createTable(
  holder: HTMLElement,
  chosen: (row: number | undefined, area: Area | undefined) => void,
): TableView {
  let table: TableData | undefined
  let order: number[] = []
  let sorted: { column: string; down: boolean } | undefined
  let current: number | undefined
  let shown = portion
  let units: readonly Unit[] = []
  const body = h('tbody')

  function sort() {
    if (!table) return
    order = Array.from({ length: table.rowCount }, (_, row) => row)
    const values = sorted && table.columns.find(({ name }) => name === sorted?.column)?.values
    if (!values || !sorted) return
    const way = sorted.down ? -1 : 1
    order.sort((a, b) => way * ((values[a] ?? 0) - (values[b] ?? 0)))
  }

  function rowOf(row: number) {
    const line = h('tr', { 'data-row': row, tabindex: -1, 'aria-selected': 'false' })
    for (const [i, { values }] of (table?.columns ?? []).entries())
      line.append(h('td', {}, short((values[row] ?? Number.NaN) * (units[i]?.factor ?? 1))))
    return line
  }

  function fill() {
    body.replaceChildren(...order.slice(0, shown).map(rowOf))
    mark()
  }

  function mark(focus = false) {
    let line: HTMLElement | undefined
    for (const item of body.rows) {
      const own = Number(item.dataset.row) === current
      item.setAttribute('aria-selected', String(own))
      item.tabIndex = -1
      if (own) line = item
    }
    const first = line ?? body.rows[0]
    if (first) first.tabIndex = 0
    line?.scrollIntoView({ block: 'nearest' })
    if (focus) line?.focus({ preventScroll: true })
  }

  function choose(row: number | undefined, focus = false) {
    current = row
    if (row !== undefined) {
      const at = order.indexOf(row)
      if (at >= shown) {
        shown = at + portion
        fill()
      }
    }
    mark(focus)
    chosen(row, table && row !== undefined ? areaOf(table, row) : undefined)
  }

  body.addEventListener('click', ({ target }) => {
    const line = target instanceof Element ? target.closest('tr') : undefined
    if (line) choose(Number(line.dataset.row))
  })
  body.addEventListener('keydown', (event) => {
    const line = event.target instanceof Element ? event.target.closest('tr') : undefined
    if (!line) return
    const at = order.indexOf(Number(line.dataset.row))
    const places: Readonly<Record<string, number>> = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      PageDown: at + 10,
      PageUp: at - 10,
      Home: 0,
      End: order.length - 1,
      Enter: at,
      ' ': at,
    }
    const next = places[event.key]
    if (event.key === 'Escape') return choose(undefined)
    if (next === undefined) return
    event.preventDefault()
    choose(order[Math.max(0, Math.min(order.length - 1, next))], true)
  })

  function build() {
    if (!table) return holder.replaceChildren()
    const { columns, rowCount } = table
    const heads = columns.map(({ name }, i) => {
      const own = sorted?.column === name
      const unit = units[i]?.name
      const head = h('th', {
        scope: 'col',
        'aria-sort': own ? (sorted?.down ? 'descending' : 'ascending') : undefined,
      })
      head.append(
        button(
          h('span', {}, words(name.replace(real, '')), unit && h('small', {}, ` ${unit}`)),
          () => {
            sorted = { column: name, down: own ? !sorted?.down : true }
            sort()
            build()
          },
          { title: `Sort by ${name}` },
        ),
      )
      return head
    })
    const more = h('p', { class: 'more' })
    const fillMore = () => {
      fill()
      const left = rowCount - shown
      more.replaceChildren()
      if (left > 0)
        more.append(
          button(
            `Show ${count(Math.min(portion, left))} more of ${plural(rowCount, 'row')}`,
            () => {
              shown += portion
              fillMore()
            },
          ),
        )
    }
    fillMore()
    holder.replaceChildren(
      h(
        'table',
        { role: 'grid', 'aria-label': 'Measurements', 'aria-rowcount': rowCount },
        h('thead', {}, h('tr', {}, ...heads)),
        body,
      ),
      more,
    )
  }

  return {
    show(next) {
      const had = table
      table = next && { ...next, columns: inOrder(next.columns) }
      current = undefined
      shown = portion
      units = (table?.columns ?? []).map((column) => unitFor(column.unit, largest(column)))
      if (!next?.columns.some(({ name }) => name === sorted?.column)) sorted = undefined
      if (!next && !had) return
      sort()
      build()
      chosen(undefined, undefined)
    },
    choose,
    chooseAt(at) {
      if (table) choose(rowAt(table, at))
    },
    text: (kind) => (table ? tableText(table, kind) : ''),
  }
}
