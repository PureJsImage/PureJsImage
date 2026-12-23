import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { merge } from '../scripts/ci-store.ts'

it('records failed probes, directory searches, child imports and worker reads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-reads-'))
  try {
    execFileSync(process.execPath, [
      '--input-type=module',
      '-e',
      `
    import {startRecording} from './scripts/ci-record.ts'
    import fs from 'node:fs'
    import {Worker} from 'node:worker_threads'
    import {execFile} from 'node:child_process'
    import {promisify} from 'node:util'
    const trace=startRecording('file.test.ts',process.argv[1])
    fs.existsSync('absent.txt')
    fs.readdirSync('tests/helpers')
    fs.globSync('*.ts',{cwd:'scripts'})
    await promisify(execFile)(process.execPath,['--input-type=module','-e',"import './src/abort.ts'; import {stat} from 'node:fs/promises'; await stat('package.json')"])
    const worker=new Worker(new URL("data:text/javascript,import fs from 'node:fs';fs.readFileSync('README.md')"),{execArgv:[]})
    await new Promise((resolve,reject)=>worker.once('exit',resolve).once('error',reject))
    trace.save(7)
   `,
      dir,
    ])
    const result = merge('a'.repeat(40), ['file.test.ts'], undefined, ['file.test.ts'], dir)
    expect(result.checks['file.test.ts']?.reads).toEqual(
      expect.arrayContaining([
        'absent.txt',
        'tests/helpers/',
        'glob:scripts/*.ts',
        'src/abort.ts',
        'package.json',
        'README.md',
      ]),
    )
    expect(merge('b'.repeat(40), ['file.test.ts'], result, [], dir).checks).toEqual(result.checks)
    expect(() => merge('c'.repeat(40), ['missing'], undefined, ['missing'], dir)).toThrow(
      /Missing recording/u,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
