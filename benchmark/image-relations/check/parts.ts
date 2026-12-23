import { compareTasks } from './compare.ts'
import { copiesTasks } from './copies.ts'
import type { Inputs } from './inputs.ts'
import { locateTasks } from './locate.ts'
import type { Task } from './task.ts'
import { viewTasks } from './view.ts'

export const partNames = ['locate', 'copies', 'compare', 'view'] as const
export type Part = (typeof partNames)[number]
export const isPart = (name: string): name is Part => partNames.some((part) => part === name)

/** The tasks of one part. A quick run has every tenth one. */
export function tasksOf(part: Part, inputs: Inputs, quick: boolean): Task[] {
  // One collection is one task, so a quick run has a smaller collection in its place.
  if (part === 'copies') return copiesTasks(inputs, quick)
  const tasks = { locate: locateTasks, compare: compareTasks, view: viewTasks }[part](inputs)
  return quick ? tasks.filter((_, i) => i % 10 === 4) : tasks
}
