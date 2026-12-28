import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { isAbsolute, join, normalize } from 'node:path'
import { Unreadable } from './answer.ts'
import type { Grid } from './truth.ts'

/**
 * The text of a plain file of up to 4 MB. The checks and the read use one open file, so it cannot
 * change in between. A link or a pipe is not opened.
 */
export function textOf(path: string): { readonly text: string } | { readonly problem: string } {
  let file: number
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch {
    return { problem: 'missing' }
  }
  try {
    const info = fstatSync(file)
    if (!info.isFile()) return { problem: 'missing' }
    if (info.size > 4_000_000) return { problem: 'larger than 4 MB' }
    return { text: readFileSync(file, 'utf8') }
  } finally {
    closeSync(file)
  }
}

export function insideFolder(folder: string, name: string) {
  const path = normalize(name)
  if (isAbsolute(path) || path.startsWith('..') || path.includes('\0')) return undefined
  let at = folder
  const parts = path.split('/')
  for (const [index, part] of parts.entries()) {
    if (Buffer.byteLength(part) > 255) return undefined
    at = join(at, part)
    const info = lstatSync(at, { throwIfNoEntry: false })
    if (!info || (index === parts.length - 1 ? !info.isFile() : !info.isDirectory()))
      return undefined
  }
  return at
}

function rows(folder: string, name: string, header: string, max: number) {
  const path = insideFolder(folder, name)
  const file = path ? textOf(path) : { problem: 'missing' }
  if ('problem' in file) throw new Unreadable(`The table ${name} is ${file.problem}`)
  const lines = file.text.trim().split(/\r?\n/, max + 2)
  const cells = (line: string) => line.split(',', 4).map((v) => v.trim().replace(/^"(.*)"$/, '$1'))
  if (cells(lines.shift() ?? '').join(',') !== header || lines.length > max)
    throw new Unreadable(`Expected ${header} and up to ${max} rows in ${name}`)
  const columns = header.split(',').length
  return lines.map((line, i) => {
    const fields = cells(line)
    if (
      fields.length !== columns ||
      fields.some(
        (v) =>
          v.length > 64 ||
          !/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(v) ||
          !Number.isFinite(Number(v)),
      )
    )
      throw new Unreadable(`Check the numbers in row ${i + 2} of ${name}`)
    return fields.map(Number)
  })
}

export function places(folder: string, answer: readonly string[], grid: Grid) {
  const name = answer[0]
  if (!answer.length) return new Map<string, number>()
  if (!name || answer.length !== 1) throw new Unreadable('Give one CSV file in answer')
  const seen = new Map<string, number>()
  for (const [x, y, r] of rows(folder, name, 'x,y,ratio', grid.width * grid.height)) {
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || r === undefined)
      throw new Unreadable('Give whole column and row numbers')
    const item = `${x},${y}`
    if (seen.has(item)) throw new Unreadable(`Repeated place ${item}`)
    seen.set(item, r)
  }
  return seen
}

export function checkSpectrum(
  folder: string,
  name: string | undefined,
  wanted: readonly (readonly number[])[],
) {
  if (!name) return 'the spectrum is missing'
  try {
    const actual = rows(folder, name, 'shift,counts', wanted.length)
    const counts = new Map(actual.map(([shift, count]) => [shift, count]))
    if (
      counts.size !== wanted.length ||
      wanted.some(([shift, count]) => counts.get(shift) !== count)
    )
      return 'the spectrum differs from the stored channels'
  } catch (error) {
    if (error instanceof Unreadable) return error.message
    throw error
  }
}
