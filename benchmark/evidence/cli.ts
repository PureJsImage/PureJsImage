// The command line of the test set. README.md explains it.
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { build, closeBrowser, stage, writeHashes } from './build.ts'
import { grade } from './score.ts'
import { allIds as ids, isTask, longerIds, ids as original, tasks } from './tasks.ts'

const help = `Use one of these:
  list                     the ids of the 32 tasks
  stage TASK FOLDER        write the files and the text of a task into a new folder
  stage longer FOLDER      the eight tasks for folders, long documents and the large map
  stage all FOLDER         the same for all tasks, each in a folder of its own
  score TASK FOLDER        check answer.json in this folder and print one line. --json prints an object
  practice                 score good, bad and tricky answers to all tasks. --only TASK takes one, --keep FOLDER keeps them
                           --shard I/N takes one of N parts starting at 0. --only longer takes the eight new tasks
  hashes                   make all files and write both lists of hashes
--other-versions uses files that other versions of Chrome, Ghostscript or Python made.`

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: 'boolean', default: false },
      'other-versions': { type: 'boolean', default: false },
      shard: { type: 'string' },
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
  if (command === 'hashes' && !id) {
    await writeHashes(original)
    return writeHashes(longerIds)
  }
  if (command === 'practice' && !id) {
    const { practice } = await import('./practice.ts')
    const only = values.only
    if (only !== undefined && only !== 'longer' && !isTask(only))
      throw new Error(`There is no task ${only}`)
    const selected = only === 'longer' ? longerIds : only ? [only] : ids
    const shard = values.shard ?? '0/1'
    const [index = -1, total = 0] = shard.split('/').map(Number)
    if (!/^\d+\/\d+$/.test(shard) || index >= total || total > selected.length)
      throw new Error('Use --shard I/N, starting at 0, with at least one task per shard')
    if (
      !(await practice(
        selected.filter((_, i) => i % total === index),
        values.keep,
        other,
      ))
    )
      process.exitCode = 1
    return
  }
  if (command === 'stage' && (id === 'all' || id === 'longer') && folder) {
    mkdirSync(folder, { recursive: true })
    const selected = id === 'all' ? ids : longerIds
    for (const one of selected) await stage(one, join(folder, one), other)
    return console.log(`${selected.length} tasks are in ${resolve(folder)}`)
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
