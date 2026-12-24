import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { generateText, isStepCount } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { pdf } from './files.ts'

const folder = await mkdtemp(join(tmpdir(), 'purejsimage-just-bash-'))
after(() => rm(folder, { recursive: true, force: true }))
const reports = join(folder, 'reports')
await mkdir(reports)
await writeFile(join(reports, 'report.pdf'), pdf('Contents', 'Measured output power 23.41 dBm'))

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
}

test('a model finds a page with the shell and gets its picture', async () => {
  // The example opens ./reports.
  const before = process.cwd()
  process.chdir(folder)
  after(() => process.chdir(before))
  const { tools } = await import('../examples/tools.ts')
  const calls = [
    ['bash', { command: 'purejsimage text report.pdf --page 2 2>/dev/null | grep -c dBm' }],
    ['bash', { command: 'purejsimage view report.pdf --page 2 | jq -r .picture' }],
    ['look', { path: 'report-view-p2.png' }],
  ] as const
  const outputs: string[] = []
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const last = prompt.at(-1)
      if (last?.role === 'tool') outputs.push(JSON.stringify(last.content))
      const call = calls[outputs.length]
      return {
        content: [
          call
            ? {
                type: 'tool-call',
                toolCallId: String(outputs.length),
                toolName: call[0],
                input: JSON.stringify(call[1]),
              }
            : { type: 'text', text: '23.41 dBm, on page 2.' },
        ],
        finishReason: { unified: call ? 'tool-calls' : 'stop', raw: undefined },
        usage,
        warnings: [],
      }
    },
  })
  const { text } = await generateText({
    model,
    tools,
    stopWhen: isStepCount(5),
    prompt: 'What is the output power in report.pdf?',
  })
  assert.equal(text, '23.41 dBm, on page 2.')
  assert.match(outputs[0] ?? '', /"stdout":"1\\n"/)
  assert.match(outputs[1] ?? '', /report-view-p2\.png/)
  const [, data = ''] =
    /"mediaType":"image\/png","data":\{"type":"data","data":"([^"]+)"/.exec(outputs[2] ?? '') ?? []
  assert.equal(Buffer.from(data, 'base64').toString('latin1', 1, 4), 'PNG')
  assert.deepEqual(await readdir(reports), ['report.pdf'])
})

test('the README shows the examples that these tests run', async () => {
  const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
  assert((await read('README.md')).includes(await read('examples/tools.ts')))
})

test('the shell example runs one command on a folder', async () => {
  const run = (command: string) => {
    const example = new URL('../examples/shell.ts', import.meta.url).pathname
    const args = [...process.execArgv.filter((arg) => !arg.startsWith('--test')), example]
    return spawnSync(process.execPath, [...args, reports, command], { encoding: 'utf8' })
  }
  const { stdout, stderr, status } = run('purejsimage view report.pdf --page 1 >/dev/null && ls')
  assert.equal(status, 0, stderr)
  assert.equal(stdout, 'report-view-p1.png\nreport.pdf\n')
  assert.equal(run('purejsimage inspect nothing.pdf').status, 1)
  assert.deepEqual(await readdir(reports), ['report.pdf'])
})
