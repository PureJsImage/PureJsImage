import earlierRun from '../../../benchmark/agent-tasks/results/2026-12-23-earlier-tasks.json' with {
  type: 'json',
}
import findRun from '../../../benchmark/agent-tasks/results/2026-12-23-find-compare-read.json' with {
  type: 'json',
}
import discoveryRun from '../../../benchmark/agent-tasks/results/2026-12-24-discovery.json' with {
  type: 'json',
}

const folder = 'https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/agent-tasks/results'
export const evidenceUrl =
  'https://github.com/PureJsImage/PureJsImage/blob/main/docs/architecture/image-programs-evidence.md#all-40-tasks-again-with-a-repaired-test-box'

/** The build after 0.29.0 that agents used. */
export const tested = 'f7d799040'
export const testedUrl = `https://github.com/PureJsImage/PureJsImage/commit/${tested}`
export const model = 'Claude Sonnet 5.6'
/** One group had this line in `CLAUDE.md`. */
export const projectLine =
  'For images, use purejsimage and read node_modules/purejsimage/AGENTS.md first.'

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
    right: (group: string) => right(attemptsOf(group)),
    used: (group: string) => used(attemptsOf(group)),
    usedShare: (group: string) => {
      return `${(attemptsOf(group).filter((item) => item.used).length / attemptsOf(group).length) * 100}%`
    },
    steps: (group: string) => mean(attemptsOf(group).map((item) => item.turns)).toFixed(0),
    nameOf: (group: string) => groups.find((item) => item.id === group)?.name ?? group,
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
      line('Mean recorded cost of an attempt', (list) => {
        return dollars(mean(list.map((item) => item.dollars)))
      }),
      // An attempt that gives up early is cheap, so also count what one right answer costs.
      line('Recorded cost for each right answer', (list) =>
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
    { id: 'skill', name: 'PureJsImage and three draft skills' },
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

const free = discoveryRun.attempts
const times = (test: (item: (typeof free)[number]) => boolean) =>
  `${free.filter(test).length} of ${free.length}`
const packages = Object.entries(
  Object.groupBy(
    free.flatMap((item) => item.chose),
    (name) => name,
  ),
)
  .map(([name, uses = []]) => ({ name, count: uses.length }))
  .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))

/** Do agents find PureJsImage when nothing names it and they can use the web? */
export const discovery = {
  url: `${folder}/2026-12-24-discovery.json`,
  answer: `No. In ${free.length} attempts, PureJsImage did not show up once. No agent read about it, named it or installed it.`,
  lines: [
    `On ${discoveryRun.date} the same agent tried ${discoveryRun.tasks.length} of these tasks in ${free.length} attempts. It began without packages, could install any package from npm, and could search and read the web. PureJsImage ${discoveryRun.latest} was on npm. The request did not name it.`,
    `The answers were right in ${times(({ result }) => result === 'correct')} attempts, so the agents did not need us for these tasks. One attempt ran out of time.`,
    `Agents seldom look for a package. They searched the web in ${times((item) => item.webSearches > 0)} attempts and npm in ${times((item) => item.npmSearches > 0)}. In ${times((item) => !item.webSearches && !item.npmSearches && !item.pagesRead)} they did not look at all.`,
    `They install what they know already: ${packages
      .slice(0, 5)
      .map(({ name, count }) => `\`${name}\` in ${count} attempts`)
      .join(
        ', ',
      )}. In ${times((item) => !item.chose.length)} they installed nothing and wrote their own code.`,
    'To get PureJsImage used, name it in the notes of your project. `npx purejsimage setup` adds the line. This needs version 0.31.0 or newer.',
  ],
} as const

// The page and its Markdown copy both show the lists below.

export const answer = `It depends on the task. On ${earlier.run.tasks.length} tasks that convert, measure and combine pictures, agents with PureJsImage gave the right answer in ${earlier.share('purejsimage')} of attempts, against ${earlier.share('common')} with common image tools. On ${find.run.tasks.length} tasks that find, compare and read pictures, every group was right in ${find.leastShare} of attempts or more, and PureJsImage made a difference in only one of them.`

export const facts: readonly string[] = [
  `The agent was ${model}. PureJsImage was [build ${tested}](${testedUrl}), which is newer than 0.29.0. We wrote the tasks and we make PureJsImage. The limits are at the end of this page.`,
  `Agents often ignore a package that is only installed. In the ${find.run.tasks.length} newer tasks they ran PureJsImage in ${find.used('purejsimage')} attempts. With one line in \`CLAUDE.md\` they ran it in ${find.used('note')}, and with three draft skills in ${find.used('skill')}.`,
  `These three groups were right in ${find.right('purejsimage')}, ${find.right('note')} and ${find.right('skill')} of 40 attempts. The line and the skills changed which tool the agent chose. This test does not show that they make answers better.`,
]

/** Each miss of a group with PureJsImage, read from the logs. */
export const misses: readonly string[] = [
  'Volume in OME-Zarr: one agent imported an internal file of the package and took big-endian numbers for little-endian ones. The other agent used the public functions and got it right.',
  'Two pixel sizes in one microscope file: one agent did not use PureJsImage, took one of the sizes and did not say that they disagree.',
  'Find, compare and read pictures, first try: two agents did not open PureJsImage, wrote their own search and ran out of time.',
  'Two other agents had the right copies from PureJsImage after half a minute. They then searched again for each of the other files until the time was over. We changed the guide in the package because of this.',
  'Three agents had found every picture that was there. They ran out of time while they looked for one more that is in none of the files. One of them did so again in the repeat, with the right answer already saved.',
]

export const method: readonly string[] = [
  `The agent was \`${findRun.model}\` in ${findRun.agent}, on ${findRun.date}.`,
  'All groups got the same request, files and limits. The request did not mention PureJsImage. It pointed to `package.json` and the installed packages.',
  `All groups had Node.js and common command-line tools. All except “${find.nameOf('free')}” also had the packages sharp, jimp, geotiff, utif, pngjs and jpeg-js.`,
  `The groups with PureJsImage had it next to these packages. One had 0.29.0 from npm. The others had [build ${tested}](${testedUrl}) from the repository.`,
  `Only the ${find.run.tasks.length} newer tasks had the groups “${find.nameOf('free')}”, “${find.nameOf('note')}” and “${find.nameOf('skill')}”.`,
  `“${find.nameOf('free')}” began without packages. The agent could install any package from npm. The newest PureJsImage there was 0.29.0, which cannot find copies, line up two pictures or draw PDF pages. No agent chose it.`,
  `“${find.nameOf('note')}” had this line in the file \`CLAUDE.md\` of the project: “${projectLine}”`,
  `“${find.nameOf('skill')}” had these skills in the project. The agent decided if it opened one. We did not test the [public skill](https://github.com/PureJsImage/skills) 0.1.0.`,
  'Each attempt began with a new agent in a closed box: 3 GB of memory, 4 processor cores, at most 30 minutes and $2. Only the group that could install packages reached the npm registry.',
  'A script checked the files that the agent left. It compares numbers and pixels with reference results from other software. The agent never saw the checks.',
  'For ten of the earlier tasks the right answer is that the files cannot answer the question, for example when a picture has no scale.',
  'The cost is what Claude Code reported. Most attempts that ran out of time have no recorded cost and tokens. When we repeated an attempt, only the repeat counts. Tokens include text that the service had cached, which costs less.',
]

export const limits: readonly string[] = [
  'We wrote the tasks, and we also make PureJsImage. Many tasks use formats or questions that the common packages do not cover. With ordinary JPEG and PNG files, expect a smaller difference.',
  'We read earlier attempts at these tasks while we built this version, and improved it where agents got stuck. New tasks would be a harder test.',
  'It covers one model in one agent program. We did not test Codex or other agents.',
  'Each group tried each task twice, so a difference of one or two right answers can be chance.',
  'We do not compare times. The groups ran on the same computer at different hours, and it was sometimes busy.',
  'The tasks and files are not public, so that no model learns them. You can read each result but cannot repeat the test.',
]
