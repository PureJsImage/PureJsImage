import { spawnSync } from 'node:child_process'
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

let root = ''
const write = async (path: string, text: string) => {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), text)
}
const packages = ['purejsimage', '@purejsimage/one', '@purejsimage/two', '@purejsimage/zip']
const tarball = (name: string) => `${name.replace('@', '').replace('/', '-')}-1.0.0.tgz`

// This npm knows no package. It takes all of them for approval except one, which waits already.
// Inside of `npm run --silent` it gives no reason, unless the call asks for errors.
const npm = `#!/bin/sh
case $1 in
  view)
    case "$npm_config_loglevel $*" in
      *--loglevel=error*) echo 'npm error code E404' >&2 ;;
      silent*) ;;
      *) echo 'npm error code E404' >&2 ;;
    esac
    exit 1 ;;
  stage)
    echo "\${3##*/}" >>"$NPM_LOG"
    case $3 in *one*) echo 'npm error 409 already staged' >&2; exit 1 ;; esac
esac
`

/** Run a command that finds only the npm of this test, never the real one. */
function run(command: string, args: readonly string[], env: Readonly<Record<string, string>> = {}) {
  const { status, stderr } = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    env: {
      PATH: join(root, 'bin'),
      NPM_LOG: join(root, 'staged.txt'),
      ...env,
    },
  })
  return { status, stderr }
}

describe.skipIf(process.platform === 'win32')('a release that npm refuses in part', () => {
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'purejsimage-release-'))
    await write('bin/npm', npm)
    await chmod(join(root, 'bin/npm'), 0o755)
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  it('stages the other packages from a computer, and fails at the end', async () => {
    for (const script of ['release-packages.ts', 'stage-package.ts'])
      await cp(`scripts/${script}`, join(root, 'scripts', script))
    for (const name of packages) {
      const folder = name === 'purejsimage' ? '' : `packages/${name.split('/')[1]}/`
      const manifest = { name, version: '1.0.0', type: 'module', files: [] }
      await write(`${folder}package.json`, JSON.stringify(manifest))
      await write(`.tmp/integrations/${tarball(name)}`, name)
    }
    const { status, stderr } = run(process.execPath, ['scripts/release-packages.ts', '--stage'], {
      npm_config_loglevel: 'silent',
    })
    expect(status).toBe(1)
    expect(stderr).toContain('npm did not take @purejsimage/one@1.0.0. All others wait')
    expect(await readFile(join(root, 'staged.txt'), 'utf8')).toBe(
      packages.map((name) => `${tarball(name)}\n`).join(''),
    )
  })

  it('stages the other packages in the workflow, and fails at the end', async () => {
    const workflow = await readFile('.github/workflows/release.yml', 'utf8')
    const steps = workflow.split('- name: Stage each package\n        run: |\n')[1] ?? ''
    for (const name of packages) await write(`release/${tarball(name)}`, name)
    const summary = join(root, 'summary.md')
    const { status } = run('/bin/bash', ['-e', '-c', steps], { GITHUB_STEP_SUMMARY: summary })
    expect(status).toBe(1)
    const staged = (await readFile(join(root, 'staged.txt'), 'utf8')).trim().split('\n')
    expect(staged.sort()).toEqual(packages.map(tarball).sort())
    expect(await readFile(summary, 'utf8')).toContain(
      `npm did not take ${tarball('@purejsimage/one')}.`,
    )
  })
})
