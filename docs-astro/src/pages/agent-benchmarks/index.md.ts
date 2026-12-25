import {
  answer,
  cutoutTask,
  discovery,
  earlier,
  evidenceUrl,
  facts,
  find,
  limits,
  method,
  misses,
} from '../../data/agent-benchmark.ts'

export const prerender = true

const table = (columns: readonly string[], rows: readonly (readonly string[])[]) =>
  [columns, columns.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n')

const list = (items: readonly string[]) => items.map((item) => `- ${item}`).join('\n')

const tables = (round: typeof find) => `${table(['Measured', ...round.names], round.rows)}

These numbers show how many attempts at each task gave the right answer.

${round.kinds
  .map(
    (kind) => `### ${kind.name}

${table(
  ['Task', ...round.names],
  [...kind.tasks.map((task) => [task.title, ...task.right]), ['All', ...kind.shares]],
)}`,
  )
  .join('\n\n')}`

export function GET(): Response {
  return new Response(
    `# Benchmark with coding agents

## Quick Answer

${answer}

${list(facts)}

## Convert, measure and combine pictures

These ${earlier.run.tasks.length} tasks are from the test of version 0.29.0. We ran them again with three groups: common tools,
the same tools and 0.29.0, and the same tools and a later build.

${tables(earlier)}

"No answer" means that the agent said it could not finish, left out a file and said so, or ran out
of time.

## Find, compare and read pictures

These ${find.run.tasks.length} tasks are new. Only these tasks had five groups. "How we tested" says what each group had.

${tables(find)}

Every attempt that failed here ran out of time. We repeated each of these once, in all groups, because
the computer was busy. "Right answers" counts the repeat. "Right on the first try" does not.

One task made the difference: find the source of five cutouts in 38 PDF reports with 1,064 pages.
${cutoutTask.with} attempts with PureJsImage found it. With other tools it was ${cutoutTask.without}, also after the repeat.

## Do agents find PureJsImage on their own?

${discovery.answer}

${list(discovery.lines)}

## What went wrong with PureJsImage

${list(misses)}

## How we tested

${list(method)}

## Correction of the first results

The numbers that we published with version 0.29.0 were wrong. Our test box replaced text of the form
\`\${name}\` in the commands of the agents. This broke scripts in 71 of 120 attempts with common tools
and in 67 of 120 attempts with PureJsImage. We fixed the box and ran all ${earlier.run.tasks.length}
tasks again. This page shows only the new results.

## Limits of this test

${list(limits)}

Every attempt in JSON: [find, compare and read](${find.url}),
[convert, measure and combine](${earlier.url}),
[attempts with the web](${discovery.url}) · [Notes on this round and the earlier ones](${evidenceUrl}) ·
[Set up your coding agent](https://purejsimage.com/docs/agents.md)
`,
    { headers: { 'content-type': 'text/markdown; charset=utf-8' } },
  )
}
