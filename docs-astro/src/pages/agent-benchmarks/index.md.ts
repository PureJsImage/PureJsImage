import {
  cutoutTask,
  earlier,
  evidenceUrl,
  find,
  misses,
  testedUrl,
} from '../../data/agent-benchmark.ts'

export const prerender = true

const table = (columns: readonly string[], rows: readonly (readonly string[])[]) =>
  [columns, columns.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n')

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
  const { run } = find
  return new Response(
    `# Benchmark with coding agents

## Quick Answer

It depends on the task. On ${earlier.run.tasks.length} tasks that convert, measure and combine pictures,
agents with PureJsImage gave the right answer in ${earlier.share('purejsimage')} of attempts, against
${earlier.share('common')} with common image tools. On ${run.tasks.length} tasks that find, compare and read
pictures, every group was right in ${find.leastShare} of attempts or more, and PureJsImage made a
difference in only one of them.

- Agents often ignore a package that is only installed. In the ${run.tasks.length} newer tasks they ran
  PureJsImage in ${find.used('purejsimage')} attempts.
- With one line about it in the notes of the project they ran it in ${find.used('note')}. These attempts
  took ${find.steps('note')} steps on average, against ${find.steps('common')} with common tools.

## Convert, measure and combine pictures

These tasks are from the test of version 0.29.0. We ran them again with common tools, with 0.29.0
and with a later build.

${tables(earlier)}

"No answer" means that the agent said it could not finish, left out a file and said so, or ran out
of time. For some attempts that ran out of time we do not know the cost and tokens, and left them out.

## Find, compare and read pictures

${tables(find)}

Every attempt that failed here ran out of time. We repeated each of these once, in all groups, because
the computer was busy. "Right answers" counts the repeat. "Right on the first try" does not.

One task made the difference: find the source of five cutouts in 38 PDF reports with 1,064 pages.
${cutoutTask.with} attempts with PureJsImage found it. With other tools it was ${cutoutTask.without}, also after the repeat.

## What went wrong with PureJsImage

${misses.map((miss) => `- ${miss}`).join('\n')}

## How we tested

The agent was \`${run.model}\` in ${run.agent}, on ${run.date}. All groups got the same request,
files and limits, and the request did not mention PureJsImage. Each attempt began with a new agent
in a closed box. A script checked the files that the agent left.

Except for the group with 0.29.0, PureJsImage was [a build from the repository](${testedUrl}).

"${find.nameOf('free')}" began without packages and could install any package from npm. No agent
chose PureJsImage.
"${find.nameOf('note')}" had one line in the file CLAUDE.md of the project: "For images, use
purejsimage and read node_modules/purejsimage/AGENTS.md first." "${find.nameOf('skill')}" had
a draft of three [skills for PureJsImage](https://github.com/PureJsImage/skills).

## Correction of the first results

The numbers that we published with version 0.29.0 were wrong. Our test box replaced text of the form
\`\${name}\` in the commands of the agents. This broke scripts in 71 of 120 attempts with common tools
and in 67 of 120 attempts with PureJsImage. We fixed the box and ran all tasks again.

## Limits of this test

We wrote the tasks, and we also make PureJsImage. Many tasks use formats or questions that the
common packages do not cover. We read earlier attempts at these tasks while we built this version,
so new tasks would be a harder test. The tasks are not public, so that no model learns them.

Every attempt in JSON: [find, compare and read](${find.url}),
[convert, measure and combine](${earlier.url}) · [Notes on the earlier rounds](${evidenceUrl}) ·
[Guide for coding agents](https://purejsimage.com/docs/agents.md)
`,
    { headers: { 'content-type': 'text/markdown; charset=utf-8' } },
  )
}
