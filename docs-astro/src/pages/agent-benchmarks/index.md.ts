import { earlier, evidenceUrl, find, misses } from '../../data/agent-benchmark.ts'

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

On ${run.tasks.length} tasks about finding, comparing and reading pictures, agents with PureJsImage gave the
right answer in ${find.share('purejsimage')} of attempts. With common image tools it was ${find.share('common')}, and
${find.share('free')} when they could install any npm package. With one line about PureJsImage in the notes
of the project it was ${find.share('note')}.

On ${earlier.run.tasks.length} earlier tasks with web pictures, phone photos and scientific files it was
${earlier.share('purejsimage')}, against ${earlier.share('common')} with common tools.

## Find, compare and read pictures

${tables(find)}

"No answer" means that the agent said it could not finish, left out a file and said so, or ran out
of time. For some attempts that ran out of time we do not know the cost and tokens, and left them out.

## Convert, measure and combine pictures

These tasks are from the test of version 0.29.0. We ran them again with common tools, with 0.29.0
and with the new version.

${tables(earlier)}

## What went wrong with PureJsImage

${misses.map((miss) => `- ${miss}`).join('\n')}

## How we tested

The agent was \`${run.model}\` in ${run.agent}, on ${run.date}. All groups got the same request,
files and limits, and the request did not mention PureJsImage. Each attempt began with a new agent
in a closed box. A script checked the files that the agent left.

"${find.nameOf('free')}" began without packages and could install any package from npm.
"${find.nameOf('note')}" had one line in the file CLAUDE.md of the project: "For images, use
purejsimage and read node_modules/purejsimage/AGENTS.md first." "${find.nameOf('skill')}" had
the three [skills of PureJsImage](https://github.com/PureJsImage/skills), as drafted for the next version.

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
