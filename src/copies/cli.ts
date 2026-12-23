import { resolve } from 'node:path'
import { commandArguments, onceEach } from '../cli/arguments.ts'
import { checkNewFile, writeFiles } from '../cli/files.ts'
import { invalidInput } from '../errors.ts'
import { indexArgument } from '../inspect/cli.ts'
import { previewLibrary } from '../inspect/preview.ts'
import { reduce } from '../locate/features.ts'
import { nodePlatform } from '../node-platform.ts'
import { scan } from './node.ts'
import { whole } from './pack.ts'
import type { Entry } from './types.ts'

async function sheet(
  groups: readonly { names: string[] }[],
  entries: Entry[],
  signal: AbortSignal,
) {
  const pictures = new Map(entries.map((e) => [e.facts.name, e.gray]))
  const columns = Math.min(8, Math.max(1, ...groups.map((g) => g.names.length)))
  const rows = Math.max(
    1,
    groups.reduce((n, g) => n + Math.ceil(g.names.length / columns), 0),
  )
  const side = Math.min(160, Math.floor(Math.sqrt(16000000 / (rows * columns))))
  const width = side * columns,
    height = side * rows
  const data = new Uint8Array(width * height)
  let row = 0
  for (const [i, group] of groups.entries()) {
    const next = row + Math.ceil(group.names.length / columns)
    data.fill(i % 2 ? 80 : 30, row * side * width, next * side * width)
    for (const [j, file] of group.names.entries()) {
      signal.throwIfAborted()
      const gray = pictures.get(file)
      if (!gray) continue
      const p = reduce(whole(gray), side - 6)
      const x = (j % columns) * side + Math.floor((side - p.width) / 2)
      const y = (row + Math.floor(j / columns)) * side + Math.floor((side - p.height) / 2)
      for (let k = 0; k < p.height; k++)
        data.set(p.data.subarray(k * p.width, (k + 1) * p.width), (y + k) * width + x)
    }
    row = next
  }
  const library = await previewLibrary(nodePlatform, 'png')
  return library
    .fromRaw(data, { width, height, format: 'gray8', ownership: 'borrow' })
    .png()
    .toBuffer({ signal })
}

export async function copiesCommand(args: string[], signal: AbortSignal) {
  const { values, positionals, tokens } = commandArguments('copies', args, {
    index: { type: 'string' },
    sheet: { type: 'string' },
    of: { type: 'string' },
    'max-checks': { type: 'string' },
    'max-entries': { type: 'string' },
  })
  onceEach(tokens, [])
  const [folder] = positionals
  const { index, sheet: path, of, 'max-checks': checks, 'max-entries': entries } = values
  if (!folder || positionals.length !== 1)
    throw invalidInput(
      'Use purejsimage copies FOLDER [--of PICTURE] [--index FILE] [--sheet NEW.png].',
    )
  if (checks !== undefined && of === undefined)
    throw invalidInput('Use --max-checks together with --of PICTURE.')
  if (path !== undefined) {
    if (!/\.png$/i.test(path) || (index && resolve(index) === resolve(path)))
      throw invalidInput('Choose a separate .png file for the contact sheet.')
    await checkNewFile(path)
  }
  // Nobody can tell a long run from a hanging one. The report itself stays alone on stdout.
  let told = performance.now()
  const { cache, report } = await scan(folder, {
    signal,
    onProgress({ phase, completed, total }) {
      if (performance.now() - told < 10_000) return
      told = performance.now()
      console.error(
        `copies: ${phase} ${completed} of ${total}.${index && phase === 'read' ? ' Stop at any time. The index keeps the files read so far.' : ''}`,
      )
    },
    ...(index !== undefined ? { index } : {}),
    ...(of !== undefined ? { of, sheet: path !== undefined } : {}),
    ...(checks !== undefined ? { maxChecks: indexArgument(checks, '--max-checks') } : {}),
    ...(entries !== undefined
      ? { maxEntriesPerFile: indexArgument(entries, '--max-entries') }
      : {}),
  })
  const { sheet: places, ...facts } = report
  if (path === undefined) {
    const shown =
      of === undefined
        ? report.groups.length && 'the groups'
        : report.places.length && 'each place next to the picture'
    return shown
      ? { ...facts, notes: [...facts.notes, `Use --sheet NEW.png to see ${shown}.`] }
      : facts
  }
  if (of !== undefined && !places)
    return {
      ...facts,
      notes: [...facts.notes, 'There is no place to show, so no sheet was written.'],
    }
  const data = places?.bytes ?? (await sheet(report.groups, cache.entries, signal))
  await writeFiles([{ path, data }], signal)
  return { ...facts, sheet: path }
}
