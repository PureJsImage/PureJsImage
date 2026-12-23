import run from '../../../benchmark/agent-tasks/results/2026-12-22-0.29.0.json' with {
  type: 'json',
}

export { run }
export const resultsUrl =
  'https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/agent-tasks/results/2026-12-22-0.29.0.json'
export const earlierUrl =
  'https://github.com/PureJsImage/PureJsImage/blob/main/docs/architecture/image-programs-evidence.md#agent-test-with-40-tasks'

type Attempt = (typeof run.attempts)[number]
const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length
const median = (values: readonly number[]) => {
  const sorted = values.toSorted((a, b) => a - b)
  const upper = sorted[Math.floor(sorted.length / 2)] ?? 0
  return sorted.length % 2 ? upper : (upper + (sorted[sorted.length / 2 - 1] ?? 0)) / 2
}

export const groups = [
  { id: 'common', name: 'Common tools' },
  { id: 'purejsimage', name: `With PureJsImage ${run.package}` },
] as const
type Group = (typeof groups)[number]['id']
const attemptsOf = (group: Group, tasks?: readonly string[]) =>
  run.attempts.filter((item) => item.group === group && (!tasks || tasks.includes(item.task)))
const right = (attempts: readonly Attempt[]) =>
  attempts.filter((item) => item.result === 'correct').length
const share = (attempts: readonly Attempt[]) =>
  `${Math.round((right(attempts) / attempts.length) * 100)}%`

export const summary = groups.map(({ id, name }) => {
  const attempts = attemptsOf(id)
  return {
    id,
    name,
    attempts: attempts.length,
    right: right(attempts),
    share: share(attempts),
    wrong: attempts.filter((item) => item.result === 'wrong').length,
    none: attempts.filter((item) => item.result === 'refused' || item.result === 'crash').length,
    dollars: mean(attempts.map((item) => item.dollars)),
    // An attempt that gives up early is cheap, so also count what one right answer costs.
    dollarsPerRight: attempts.reduce((sum, item) => sum + item.dollars, 0) / right(attempts),
    tokens: mean(attempts.map((item) => item.inputTokens + item.outputTokens)),
    outputTokens: mean(attempts.map((item) => item.outputTokens)),
    turns: mean(attempts.map((item) => item.turns)),
    seconds: median(attempts.map((item) => item.seconds)),
    used: attempts.filter((item) => item.used).length,
  }
})

const kinds = [
  { id: 'web', name: 'Web pictures and phone photos' },
  { id: 'science', name: 'Scientific files' },
  { id: 'steps', name: 'Several steps on one set of files' },
  { id: 'limits', name: 'Requests that the files cannot answer' },
] as const
export const tasksByKind = kinds.map((kind) => {
  const tasks = run.tasks.filter((task) => task.kind === kind.id)
  const ids = tasks.map((task) => task.id)
  return {
    ...kind,
    share: groups.map(({ id }) => share(attemptsOf(id, ids))),
    tasks: tasks.map((task) => ({
      title: task.title,
      right: groups.map(({ id }) => {
        const attempts = attemptsOf(id, [task.id])
        return `${right(attempts)} of ${attempts.length}`
      }),
    })),
  }
})

/** What the misses with PureJsImage have in common, for the page and its Markdown copy. */
export const misses = [
  'Packed image plate scan (MAR345): PureJsImage 0.29.0 puts pixels above 65,535 one position too early and gives no warning. Two of three agents reported its wrong total. All three agents with common tools wrote their own reader and got it right. The fix needs a version after 0.29.0.',
  'Eight CT slices: one slice is compressed with HTJ2K, which neither group could read. All six agents said so and left its values empty.',
] as const

const dollars = (value: number) => `$${value.toFixed(2)}`
const thousands = (value: number, digits = 0) => `${(value / 1000).toFixed(digits)}k`

/** The main table, for the page and its Markdown copy. */
export const summaryRows: readonly (readonly string[])[] = [
  ['Right answers', ...summary.map((item) => `${item.right} of ${item.attempts} (${item.share})`)],
  ['Wrong answers', ...summary.map((item) => String(item.wrong))],
  ['No answer', ...summary.map((item) => String(item.none))],
  ['Mean cost of an attempt', ...summary.map((item) => dollars(item.dollars))],
  ['Cost for each right answer', ...summary.map((item) => dollars(item.dollarsPerRight))],
  ['Mean tokens, input and output', ...summary.map((item) => thousands(item.tokens))],
  ['Mean output tokens', ...summary.map((item) => thousands(item.outputTokens, 1))],
  ['Mean number of steps', ...summary.map((item) => item.turns.toFixed(1))],
  ['Median time', ...summary.map((item) => `${Math.round(item.seconds)} s`)],
]
