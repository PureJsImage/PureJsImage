import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import {
  type Answer,
  isAnswer,
  resultOf,
  runTogether,
  saved,
  type Wanted,
} from '../blocks/session.ts'
import type { Step } from '../blocks/step.ts'
import { cutTo } from './levels.ts'
import type { OpenFile } from './open-file.ts'
import { resultOfSteps } from './program.ts'

/** Keep the image of a step between programs. The next program can start from it. */
export const kept = (step: Step): Step =>
  step.image.keep ? step : { ...step, image: { ...step.image, keep: true } }

/**
 * Answer several requests about an open file. The images between the steps stay in memory as far as
 * the file may keep them, so that a program with another last step begins there. A job that needs
 * all of the memory runs on its own, as if the file were not open.
 */
export async function answerFrom(
  file: OpenFile,
  requests: readonly Wanted[],
): Promise<PromiseSettledResult<Answer>[]> {
  const { engine, platform } = file
  throwIfAborted(file.signal)
  const source = kept(cutTo(file.first, file.select.region))
  const programs = await Promise.allSettled(
    requests.map(async (request) => {
      const { steps } = request
      const last = steps.length - 1
      const adapt = (next: Step, i: number) => (i < last ? kept(next) : next)
      const step = await resultOfSteps(steps, source, { adapt })
      const result = await resultOf(request, step, platform)
      const values = [result, ...step.automatic.map(({ value }) => value)]
      return { step, values, signal: combineAbortSignals(file.signal, request.signal) }
    }),
  )
  const wanted = programs.flatMap((item) => (item.status === 'fulfilled' ? [item.value] : []))
  if (engine.plan(wanted).refusal) await file.forget()
  if (engine.plan(wanted).refusal)
    return (await runTogether(file.input, requests, { signal: file.signal })).answers
  file.remember(wanted.flatMap(({ values }) => values))
  file.beginRead()
  const running = engine.run(wanted)
  let next = 0
  const answers = await Promise.allSettled(
    programs.map(async (item, i): Promise<Answer> => {
      if (item.status === 'rejected') throw item.reason
      const { step } = item.value
      const [value, ...found] = (await running[next++]) ?? []
      if (!isAnswer(value)) throw Error('The program gave no result')
      return { value, steps: saved(requests[i]?.steps ?? [], step, found), notes: step.notes }
    }),
  )
  await engine.idle()
  await file.settle()
  return answers
}
