import earlierRun from '../../../benchmark/agent-tasks/results/2026-12-23-earlier-tasks.json' with {
  type: 'json',
}
import findRun from '../../../benchmark/agent-tasks/results/2026-12-23-find-compare-read.json' with {
  type: 'json',
}

const folder = 'https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/agent-tasks/results'
export const evidenceUrl =
  'https://github.com/PureJsImage/PureJsImage/blob/main/docs/architecture/image-programs-evidence.md#agent-test-with-40-tasks'

/** The build after 0.29.0 that agents used. */
export const tested = 'f7d799040'
export const testedUrl = `https://github.com/PureJsImage/PureJsImage/commit/${tested}`

interface Attempt {
  readonly group: string
  readonly task: string
  readonly result: string
  /** Whether the agent ran PureJsImage. It was free to use anything that was installed. */
  readonly used: boolean
  /** Null for an attempt that ran out of time. */
  readonly dollars: number | null
  readonly inputTokens: number | null
  readonly outputTokens: number | null
  readonly turns: number | null
  readonly seconds: number
  /** The first try ran out of time, and this is the second one. */
  readonly repeated?: boolean
  /** What an agent installed that was free to choose. */
  readonly chose?: readonly string[]
}
interface Run {
  readonly date: string
  readonly model: string
  readonly agent: string
  readonly tasks: readonly { readonly id: string; readonly kind: string; readonly title: string }[]
  readonly attempts: readonly Attempt[]
}
interface Named {
  readonly id: string
  readonly name: string
}

const sum = (values: readonly (number | null)[]) =>
  values.reduce<number>((total, value) => total + (value ?? 0), 0)
/** Attempts without a number are left out. */
const mean = (values: readonly (number | null)[]) =>
  sum(values) / values.filter((value) => value !== null).length
const right = (attempts: readonly Attempt[]) =>
  attempts.filter((item) => item.result === 'correct').length
const share = (attempts: readonly Attempt[]) =>
  `${Math.round((right(attempts) / attempts.length) * 100)}%`
const used = (attempts: readonly Attempt[]) =>
  `${attempts.filter((item) => item.used).length} of ${attempts.length}`
const dollars = (value: number) => `$${value.toFixed(2)}`
const thousands = (value: number, digits = 0) => `${(value / 1000).toFixed(digits)}k`

/** One set of tasks with every group that tried it, for the page and its Markdown copy. */
function round(run: Run, file: string, every: readonly Named[], kinds: readonly Named[]) {
  const groups = every.filter((group) => run.attempts.some((item) => item.group === group.id))
  const attemptsOf = (group: string, tasks?: readonly string[]) =>
    run.attempts.filter((item) => item.group === group && (!tasks || tasks.includes(item.task)))
  const all = groups.map((group) => attemptsOf(group.id))
  const line = (name: string, value: (attempts: readonly Attempt[]) => string) => [
    name,
    ...all.map(value),
  ]
  const count = (...results: readonly string[]) => {
    return (attempts: readonly Attempt[]) =>
      String(attempts.filter((item) => results.includes(item.result)).length)
  }
  return {
    run,
    url: `${folder}/${file}`,
    names: groups.map((group) => group.name),
    /** Right answers of one group in percent. */
    share: (group: string) => share(attemptsOf(group)),
    /** The lowest share of right answers of all groups. */
    leastShare: `${Math.min(...all.map((attempts) => Number.parseInt(share(attempts), 10)))}%`,
    used: (group: string) => used(attemptsOf(group)),
    dollars: (group: string) => dollars(mean(attemptsOf(group).map((item) => item.dollars))),
    steps: (group: string) => mean(attemptsOf(group).map((item) => item.turns)).toFixed(0),
    nameOf: (group: string) => groups.find((item) => item.id === group)?.name ?? group,
    attempts: sum(all.map((attempts) => attempts.length)),
    rows: [
      line('Right answers', (list) => `${right(list)} of ${list.length} (${share(list)})`),
      line('Right on the first try', (list) => {
        return `${right(list.filter((item) => !item.repeated))} of ${list.length}`
      }),
      line('Wrong answers', count('wrong')),
      line('No answer', count('refused', 'crash')),
      line('Attempts that ran PureJsImage', (list) =>
        list.some((item) => item.group !== 'common') ? used(list) : '-',
      ),
      // The cost of an attempt that ran out of time is not always known.
      line('Mean cost of an attempt', (list) => dollars(mean(list.map((item) => item.dollars)))),
      // An attempt that gives up early is cheap, so also count what one right answer costs.
      line('Cost for each right answer', (list) =>
        dollars(sum(list.map((item) => item.dollars)) / right(list)),
      ),
      line('Mean tokens, input and output', (list) =>
        thousands(
          mean(list.map((item) => item.inputTokens)) + mean(list.map((item) => item.outputTokens)),
        ),
      ),
      line('Mean output tokens', (list) =>
        thousands(mean(list.map((item) => item.outputTokens)), 1),
      ),
      line('Mean number of steps', (list) => mean(list.map((item) => item.turns)).toFixed(1)),
    ],
    kinds: kinds.map((kind) => {
      const tasks = run.tasks.filter((task) => task.kind === kind.id)
      const ids = tasks.map((task) => task.id)
      return {
        ...kind,
        shares: groups.map((group) => share(attemptsOf(group.id, ids))),
        tasks: tasks.map((task) => ({
          title: task.title,
          right: groups.map((group) => {
            const attempts = attemptsOf(group.id, [task.id])
            return `${right(attempts)} of ${attempts.length}`
          }),
        })),
      }
    }),
  }
}

/** Written for this version: find, compare and read pictures. */
export const find = round(
  findRun,
  '2026-12-23-find-compare-read.json',
  [
    { id: 'common', name: 'Common tools' },
    { id: 'free', name: 'Any npm package' },
    { id: 'purejsimage', name: 'With PureJsImage' },
    { id: 'note', name: 'PureJsImage and one line in the notes' },
    { id: 'skill', name: 'PureJsImage and its skills' },
  ],
  [
    { id: 'find', name: 'Find and match pictures' },
    { id: 'change', name: 'Find what changed' },
    { id: 'read', name: 'Read large, layered and scanned files' },
  ],
)
export const earlier = round(
  earlierRun,
  '2026-12-23-earlier-tasks.json',
  [
    { id: 'common', name: 'Common tools' },
    { id: 'previous', name: 'With PureJsImage 0.29.0' },
    { id: 'purejsimage', name: 'With a build after 0.29.0' },
  ],
  [
    { id: 'web', name: 'Web pictures and phone photos' },
    { id: 'science', name: 'Scientific files' },
    { id: 'steps', name: 'Several steps on one set of files' },
    { id: 'limits', name: 'Requests that the files cannot answer' },
  ],
)

const cutouts = findRun.attempts.filter((item) => item.task.startsWith('n02'))
const helped = (item: Attempt) => item.group !== 'common' && item.group !== 'free'
/** The only new task that some groups never solved, with and without PureJsImage. */
export const cutoutTask = {
  with: `${right(cutouts.filter(helped))} of ${cutouts.filter(helped).length}`,
  without: `${right(cutouts.filter((item) => !helped(item)))} of ${cutouts.filter((item) => !helped(item)).length}`,
}

/** Each miss of a group with PureJsImage, read from the logs. */
export const misses: readonly string[] = [
  'Volume in OME-Zarr: one agent imported an internal file of the package and took big-endian numbers for little-endian ones. The other agent used the public functions and got it right.',
  'Two pixel sizes in one microscope file: one agent did not use PureJsImage, took one of the sizes and did not say that they disagree.',
  'Find, compare and read pictures, first try: two agents did not open PureJsImage, wrote their own search and ran out of time.',
  'Two other agents had the right copies from PureJsImage after half a minute. They then searched again for each of the other files until the time was over. The guide in the package now says that this is not needed.',
  'Three agents had found every picture that was there. They ran out of time while they looked for one more that is in none of the files. One of them did so again in the repeat, with the right answer already saved.',
]
