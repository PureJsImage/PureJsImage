import { throwIfAborted } from '../abort.ts'
import { connector } from '../blocks/connect.ts'
import {
  type Answer,
  answerOf,
  type Job,
  prepare,
  runTogether,
  type SessionOptions,
  type Wanted,
} from '../blocks/session.ts'
import type { Sources } from '../blocks/sources.ts'
import type { Step } from '../blocks/step.ts'
import type { OpenFile } from './open-file.ts'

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
  { again, answered }: Pick<SessionOptions, 'again' | 'answered'> = {},
): Promise<PromiseSettledResult<Answer>[]> {
  const { engine, sources, main } = file
  throwIfAborted(file.signal)
  await file.open(requests)
  const { platform } = file.input
  const job: Job = { sources, main, platform, band: 1, again, signal: file.signal }
  const first: Pick<Sources, 'load' | 'start'> = {
    load: sources.load,
    start: (opening) => kept(sources.start(opening, 1)),
  }
  const connect = connector(first, main, { adapt: kept })
  const programs = await Promise.allSettled(
    requests.map((request) => prepare(request, connect, job)),
  )
  const ready = programs.flatMap((item) => (item.status === 'fulfilled' ? [item.value] : []))
  /** The facts of the report must never be the reason why a result does not fit. */
  const wanted = (told: boolean) =>
    ready.map(({ facts, values, signal }) => ({
      values: [...values, ...(told ? facts.map(({ value }) => value) : [])],
      ...(signal ? { signal } : {}),
    }))
  const fits = (told: boolean) => !engine.plan(wanted(told)).refusal
  let told = fits(true)
  if (!told) {
    await file.forget()
    told = fits(true)
  }
  if (!told && !fits(false))
    return (
      await runTogether(file.input, requests, {
        again: again ?? false,
        ...(answered ? { answered } : {}),
        signal: file.signal,
      })
    ).answers
  file.remember(ready.flatMap(({ values }) => values))
  file.beginRead()
  const running = engine.run(wanted(told))
  let next = 0
  const made = programs.map(async (item, i): Promise<Answer> => {
    const request = requests[i]
    if (item.status === 'rejected') throw item.reason
    const { facts, ...program } = item.value
    const numbers = (await running[next++]) ?? []
    return answerOf(
      request ?? { steps: [] },
      { ...program, facts: told ? facts : [], untold: !told && facts.length > 0 },
      numbers,
      job,
    )
  })
  const answers = await Promise.allSettled(
    made.map((answer, i) => {
      const item = programs[i]
      return (item?.status === 'fulfilled' && item.value.held?.after(answer)) || answer
    }),
  )
  await engine.idle()
  await file.settle()
  for (const [i, answer] of answers.entries()) answered?.(i, answer)
  return answers
}
