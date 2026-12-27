import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PagePlace } from '../truth.ts'
import { type Op, run, type Sheet, type Tools } from './document.ts'

export function series(seed: number) {
  function draw(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * n)
  }
  function shuffle<T>(list: readonly T[]) {
    const pool = [...list]
    const out: T[] = []
    while (pool.length) out.push(...pool.splice(draw(pool.length), 1))
    return out
  }
  const used = new Set<number>()
  function code() {
    let number = 1000 + draw(9000)
    while (used.has(number)) number = 1000 + draw(9000)
    used.add(number)
    return number
  }
  return { draw, shuffle, code }
}

export const text = (
  x: number,
  y: number,
  value: string,
  size = 12,
  bold = false,
  mark?: string,
): Op => ({ kind: 'text', x, y, text: value, size, bold, mark })
export const line = (x1: number, y1: number, x2: number, y2: number, width = 0.65): Op => ({
  kind: 'line',
  x1,
  y1,
  x2,
  y2,
  width,
})
export const sheet = (ops: Op[]): Sheet => ({ width: 600, height: 800, ops })
export function marked(places: ReadonlyMap<string, PagePlace>, item: string) {
  const place = places.get(item)
  if (!place) throw new Error(`Missing mark for ${item}`)
  return [place]
}

// Send a whole folder to ReportLab in one call.
export function reports(
  tools: Tools,
  jobs: readonly { out: string; sheets: Sheet[]; title: string }[],
) {
  const path = join(tools.scratch, 'jobs.json')
  writeFileSync(path, JSON.stringify(jobs))
  run(tools.python, ['-I', join(import.meta.dirname, 'draw.py'), path])
}
