// The command line of the test set. README.md explains it.
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { build, closeBrowser, stage, writeHashes } from './build.ts'
import { grade } from './score.ts'
import { ids, isTask, tasks } from './tasks.ts'

const help = `Use one of these:
  list                     the ids of the 24 tasks
  stage TASK FOLDER        write the files and the text of a task into a new folder
  stage all FOLDER         the same for all tasks, each in a folder of its own
  score TASK FOLDER        check answer.json in this folder and print one line. --json prints an object
  practice                 score good, bad and tricky answers to all tasks. --only TASK takes one, --keep FOLDER keeps them
  hashes                   make all files and write their hashes to hashes.json
--other-versions uses files that other versions of Chrome, Ghostscript or Python made.`

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: 'boolean', default: false },
      'other-versions': { type: 'boolean', default: false },
      only: { type: 'string' },
      keep: { type: 'string' },
    },
  })
  const [command, id, folder, ...extra] = positionals
  const other = values['other-versions']
  if (extra.length) throw new Error(help)
  if (command === 'list' && !id) {
    for (const one of ids) {
      const { family } = tasks[one]
      console.log(
        `${one.padEnd(20)} ${family.padEnd(9)}${'easy' in tasks[one] ? 'easy' : ''}`.trimEnd(),
      )
    }
    return
  }
  if (command === 'hashes' && !id) return writeHashes(ids)
  if (command === 'practice' && !id) {
    const { practice } = await import('./practice.ts')
    const only = values.only
    if (only !== undefined && !isTask(only)) throw new Error(`There is no task ${only}`)
    if (!(await practice(only ? [only] : ids, values.keep, other))) process.exitCode = 1
    return
  }
  if (command === 'stage' && id === 'all' && folder) {
    mkdirSync(folder, { recursive: true })
    for (const one of ids) await stage(one, join(folder, one), other)
    return console.log(`${ids.length} tasks are in ${resolve(folder)}`)
  }
  if (!id || !folder) throw new Error(help)
  if (!isTask(id)) throw new Error(`There is no task ${id}. The command list shows them.`)
  if (command === 'stage') return stage(id, folder, other)
  if (command !== 'score') throw new Error(help)
  const { files, truth } = await build(id, other)
  const result = await grade(truth, files, folder)
  console.log(values.json ? JSON.stringify(result) : `${id} ${result.verdict}: ${result.reason}`)
  if (result.verdict !== 'right') process.exitCode = 1
}
main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  })
  .finally(closeBrowser)
