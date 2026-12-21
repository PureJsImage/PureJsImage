import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { stage } from './inputs.ts'
import { grade } from './score.ts'
import { ids, isId, tasks } from './tasks.ts'

async function practice(folder: string) {
  const { references } = await import('./reference.ts')
  const { wrong } = await import('./wrong.ts')
  mkdirSync(folder)
  const good = join(folder, 'good'),
    bad = join(folder, 'bad')
  mkdirSync(good)
  mkdirSync(bad)
  await references(good)
  for (const id of ids) {
    const correct = join(good, id),
      incorrect = join(bad, id)
    await wrong(id, correct, incorrect)
    const a = await grade(id, correct),
      b = await grade(id, incorrect)
    console.log(`${id} ${a.verdict} (${a.reason}) / ${b.verdict} (${b.reason})`)
    if (
      a.verdict !== (id === 'choice' || id === 'scale' ? 'refused-correctly' : 'pass') ||
      b.verdict !== 'wrong-answer'
    )
      process.exitCode = 1
  }
}

async function main() {
  const [command, arg, folder, ...extra] = process.argv.slice(2)
  if (command === 'list' && !arg) {
    for (const id of ids) console.log(id, tasks[id].page ? 'web' : 'offline', tasks[id].input)
    return
  }
  if (command === 'practice' && arg && !folder) return practice(arg)
  if (arg && isId(arg) && folder && !extra.length) {
    if (command === 'stage') return stage(arg, folder)
    if (command === 'score') {
      const result = await grade(arg, folder)
      console.log(`${arg} ${result.verdict} ${result.reason}`)
      if (result.verdict !== 'pass' && result.verdict !== 'refused-correctly') process.exitCode = 1
      return
    }
  }
  throw new Error('Use list, stage ID NEW_FOLDER, score ID OUTPUT_FOLDER or practice NEW_FOLDER')
}
main().catch((e: unknown) => {
  console.error('operator-error', String(e).replace(/\s+/g, ' '))
  process.exitCode = 2
})
