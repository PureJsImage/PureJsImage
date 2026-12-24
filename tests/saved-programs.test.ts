import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resultOf, savedPrograms } from '../scripts/saved-programs.ts'
import { describeBlocks } from '../src/blocks/index.ts'

// A program that an app saved must keep working in every later version. The files hold the steps of
// each published version and what they gave. `node scripts/saved-programs.ts` adds the next one.

interface Schema {
  readonly [key: string]: unknown
  readonly type?: string
  readonly enum?: readonly unknown[]
  readonly default?: unknown
  readonly required?: readonly string[]
  readonly properties?: Readonly<Record<string, Schema>>
  readonly items?: Schema
  readonly anyOf?: readonly Schema[]
  readonly oneOf?: readonly Schema[]
}
interface Saved {
  readonly library: string
  readonly steps: readonly {
    readonly name: string
    readonly accepts: readonly string[]
    readonly gives: string
    readonly table: boolean
    readonly parameters: Schema
  }[]
  readonly results: readonly {
    readonly step: string
    readonly file: string
    readonly program: Parameters<typeof resultOf>[1]
    readonly result: object
  }[]
}
const versions: readonly Saved[] = readdirSync(savedPrograms).map((name) =>
  JSON.parse(readFileSync(join(savedPrograms, name), 'utf8')),
)

/** Results that changed on purpose. Each has its reason, which is also in the changelog. */
const corrected: Readonly<Record<string, string>> = {}

/** What a value was allowed to be, and is no longer. */
function narrower(old: Schema, now: Schema | undefined, path: string): string[] {
  if (!now) return [`${path} is gone`]
  const problems: string[] = []
  if (old.type !== now.type) problems.push(`${path} was ${old.type} and is ${now.type}`)
  if (JSON.stringify(old.default) !== JSON.stringify(now.default))
    problems.push(`${path} has another default`)
  for (const value of old.enum ?? [])
    if (!now.enum?.includes(value)) problems.push(`${path} no longer takes ${value}`)
  for (const [low, sign] of [
    ['minimum', 1],
    ['exclusiveMinimum', 1],
    ['minLength', 1],
    ['minItems', 1],
    ['maximum', -1],
    ['exclusiveMaximum', -1],
    ['maxLength', -1],
    ['maxItems', -1],
  ] as const) {
    const [before, after] = [old[low], now[low]]
    if (typeof after === 'number' && (typeof before !== 'number' || sign * (after - before) > 0))
      problems.push(`${path} has a tighter ${low}`)
  }
  for (const name of now.required ?? [])
    if (!old.required?.includes(name)) problems.push(`${path} now needs ${name}`)
  for (const [name, field] of Object.entries(old.properties ?? {}))
    problems.push(...narrower(field, now.properties?.[name], `${path}.${name}`))
  if (old.items) problems.push(...narrower(old.items, now.items, `${path}[]`))
  for (const list of ['anyOf', 'oneOf'] as const)
    for (const [i, choice] of (old[list] ?? []).entries()) {
      const fits = now[list]?.some((item) => !narrower(choice, item, path).length)
      if (!fits) problems.push(`${path} lost choice ${i + 1} of ${list}`)
    }
  if (old.oneOf === undefined && now.oneOf)
    problems.push(`${path} now asks for exactly one of some`)
  if (old.anyOf === undefined && now.anyOf) problems.push(`${path} now asks for one of some`)
  return problems
}

describe.each(versions)('a program saved by $library', ({ library, steps, results }) => {
  it('has the same steps, values and defaults', () => {
    const now = new Map(describeBlocks().map((block) => [block.name, block]))
    const problems = steps.flatMap(({ name, accepts, gives, table, parameters }) => {
      const block = now.get(name)
      if (!block) return [`${name} is gone`]
      return [
        ...accepts.filter((kind) => !block.accepts.some((item) => item === kind)),
        ...(block.gives === gives ? [] : [`${name} gives ${block.gives}`]),
        ...(block.table === table ? [] : [`${name} table`]),
        ...narrower(parameters, JSON.parse(JSON.stringify(block.parameters)), name),
      ]
    })
    expect(problems, 'Add a new name and keep the old one').toEqual([])
  })

  it.each(results)('gives the same numbers for $step on $file', async (saved) => {
    const key = `${library} ${saved.step} ${saved.file}`
    const result = await resultOf(saved.file, saved.program)
    if (corrected[key]) expect(result, `${key} is as before again`).not.toEqual(saved.result)
    else expect(result).toEqual(saved.result)
  })
})
