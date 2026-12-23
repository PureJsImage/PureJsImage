import type { Inputs } from './inputs.ts'
import { partNames, tasksOf } from './parts.ts'
import type { Result } from './task.ts'

/** One process of the check. It gets the name of a task, runs it and sends the result. */
export type Reply =
  | { readonly id: string; readonly result: Result; readonly seconds: number }
  | { readonly id: string; readonly error: string }

const [corpus = '', files = '', quick = ''] = process.argv.slice(2)
const inputs: Inputs = { corpus, files }
const tasks = new Map(
  partNames.flatMap((part) =>
    tasksOf(part, inputs, quick === 'quick').map((task) => [task.id, task] as const),
  ),
)
const reply = (message: Reply) => process.send?.(message)

process.on('message', async (id: string) => {
  try {
    const task = tasks.get(id)
    if (!task) throw new Error('There is no task with this name')
    const before = process.cpuUsage()
    const result = await task.run()
    const { user, system } = process.cpuUsage(before)
    reply({ id, result, seconds: Math.round((user + system) / 1e5) / 10 })
  } catch (error) {
    reply({ id, error: error instanceof Error ? (error.stack ?? error.message) : String(error) })
  }
})
