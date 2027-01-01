import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { merge } from '../scripts/ci-store.ts'

const name = 'file.test.ts'
let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'check-reads-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

// Start the recorder as a recorded test starts it in a child process. A recording of this file
// leaves such a child alone.
function record(code: string) {
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import './scripts/ci-record.ts'
      const fs = await import('node:fs')
      const {Worker} = await import('node:worker_threads')
      const {execFile, execFileSync, spawnSync} = await import('node:child_process')
      const {promisify} = await import('node:util')
      ${code}`,
      dir,
    ],
    { env: { ...process.env, PJI_CHILD: JSON.stringify([name, dir, process.cwd(), 'child']) } },
  )
  writeFileSync(join(dir, 'test.json'), JSON.stringify({ test: name, reads: [name], ms: 7 }))
  return merge('a'.repeat(40), [name], undefined, [name], dir)
}

it('records failed probes, directory searches, child imports and worker reads', () => {
  const store = record(`
    fs.existsSync('absent.txt')
    fs.readdirSync('tests/helpers')
    fs.globSync('*.ts',{cwd:'scripts'})
    await promisify(execFile)(process.execPath,['--input-type=module','-e',"import './src/abort.ts'; import {stat} from 'node:fs/promises'; await stat('package.json')"])
    const worker=new Worker(new URL("data:text/javascript,import fs from 'node:fs';fs.readFileSync('README.md')"),{execArgv:[]})
    await new Promise((resolve,reject)=>worker.once('exit',resolve).once('error',reject))
    await import('./src/absent.ts').catch(()=>{})`)
  const reads = store.checks[name]?.reads
  for (const path of [
    'absent.txt',
    'tests/helpers/',
    'glob:scripts/*.ts',
    'src/abort.ts',
    'package.json',
    'README.md',
    'src/absent.ts',
  ])
    expect(reads).toContain(path)
  expect(reads).not.toContain('/')
  expect(reads).not.toContain('src/')
  expect(merge('b'.repeat(40), [name], store, [], dir).checks).toEqual(store.checks)
  expect(() => merge('c'.repeat(40), ['missing'], undefined, ['missing'], dir)).toThrow(
    /Missing recording/u,
  )
  // A process can stop in the middle of a line.
  for (const file of readdirSync(dir))
    if (file.endsWith('.log')) appendFileSync(join(dir, file), '"sr')
  expect(merge('d'.repeat(40), [name], undefined, [name], dir).checks[name]?.reads).toContain('/')
})

it('follows links, files named to other programs and children that are killed', () => {
  const reads = record(`
    fs.readFileSync('CLAUDE.md')
    fs.readFileSync(fs.openSync('LICENSE'))
    execFileSync('git',['init','--quiet'],{cwd:process.argv[1]})
    spawnSync('python3',['-c','','tests/fixtures/orientation.jpg','--input=biome.json'])
    spawnSync('/sbin/ldconfig',['-p'])
    spawnSync(process.execPath,['-e',"require('node:fs').readFileSync('ROADMAP.md');process.kill(process.pid,'SIGKILL')"])
  `).checks[name]?.reads
  for (const path of ['CLAUDE.md', 'AGENTS.md', 'LICENSE', 'biome.json', 'ROADMAP.md'])
    expect(reads).toContain(path)
  expect(reads).not.toContain('/')
  expect(reads).not.toContain('src/')
})

it('runs a check on every change when a program may read the whole checkout', () => {
  expect(record(`execFileSync('git',['status','--short'])`).checks[name]?.reads).toContain('/')
})
