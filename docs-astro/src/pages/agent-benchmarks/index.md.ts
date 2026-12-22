import {
  earlierUrl,
  groups,
  misses,
  resultsUrl,
  run,
  summary,
  summaryRows,
  tasksByKind,
} from '../../data/agent-benchmark.ts'

export const prerender = true

const table = (columns: readonly string[], rows: readonly (readonly string[])[]) =>
  [columns, columns.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n')
const names = groups.map((group) => group.name)

export function GET(): Response {
  const [common, library] = summary
  const tasks = tasksByKind.map(
    (kind) => `### ${kind.name}

${table(
  ['Task', ...names],
  [...kind.tasks.map((task) => [task.title, ...task.right]), ['All', ...kind.share]],
)}`,
  )
  return new Response(
    `# Benchmark with coding agents

## Quick Answer

With PureJsImage ${run.package} installed, a coding agent gave the right answer in ${library?.share} of
attempts at ${run.tasks.length} image tasks. With common image tools alone it was ${common?.share}.
On scientific files common tools did better, ${tasksByKind[1]?.share[0]} against ${tasksByKind[1]?.share[1]}, because of a bug in
PureJsImage ${run.package}.

## Results

${table(['Measured', ...names], summaryRows)}

"No answer" means that the agent said it could not finish, or left out a file and said so.

## Every task

The numbers show how many attempts gave the right answer.

${tasks.join('\n\n')}

## What went wrong with PureJsImage

${misses.map((miss) => `- ${miss}`).join('\n')}

## How we tested

The agent was \`${run.model}\` in ${run.agent}, on ${run.date}. Both groups got the same request,
files and limits, and the request did not mention PureJsImage. Each attempt began with a new agent
in a closed box without network. A script checked the files that the agent left.

We wrote the tasks, and we also make PureJsImage. Many tasks use formats that the common packages
do not read. We read earlier attempts at these tasks while we built ${run.package}, so new tasks would be a
harder test. The tasks are not public, so that no model learns them.

[Every attempt in JSON](${resultsUrl}) · [Earlier rounds](${earlierUrl}) ·
[Guide for coding agents](https://purejsimage.com/docs/agents.md)
`,
    { headers: { 'content-type': 'text/markdown; charset=utf-8' } },
  )
}
