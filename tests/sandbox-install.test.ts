import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, globSync, readFileSync, statSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const script = resolve('sandboxes/install.sh')
const sha512 = (path: string) =>
  `sha512-${createHash('sha512').update(readFileSync(path)).digest('base64')}`

let root = ''
let project = ''
let tarball = ''
const file = (...parts: string[]) => join(root, ...parts)
const write = async (path: string, text: string) => {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

// npx adds the command of this checkout to the PATH.
const systemPath = (process.env.PATH ?? '')
  .split(delimiter)
  .filter((folder) => !folder.includes('node_modules'))
  .join(delimiter)

const onPath = (tool: string) =>
  systemPath
    .split(delimiter)
    .map((folder) => join(folder, tool))
    .find((path) => existsSync(path)) ?? ''

/** Run a command without a network. HOME and npm see only the temporary folder. */
function run(command: string, args: readonly string[], path = systemPath, cwd = root) {
  const { status, stdout, stderr } = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    timeout: 20_000,
    env: {
      PATH: path,
      HOME: file('home'),
      TMPDIR: file('tmp'),
      npm_config_offline: 'true',
      npm_config_prefix: file('npm-global'),
      npm_config_update_notifier: 'false',
    },
  })
  return { status, stdout, stderr }
}
const install = (...args: string[]) => run('sh', [script, ...args])
const pinned = (...args: string[]) =>
  install('--tarball', tarball, '--integrity', sha512(tarball), '--prefix', file('all'), ...args)

// A small package with the layout of the real one. sandboxes.yml installs the real one.
const cli = `#!/usr/bin/env node
import { copyFileSync } from 'node:fs'
const [command, from, to] = process.argv.slice(2)
if (command === '--version') console.log('9.8.7')
if (command === '--help') console.log('{\\n  "commands": [\\n    "inspect FILE: facts"\\n  ]\\n}')
if (command === 'convert') copyFileSync(from, to)
`

describe.skipIf(process.platform === 'win32')('sandboxes/install.sh', () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'purejsimage-sandbox-'))
    project = file('project')
    await Promise.all(
      ['home', 'tmp', 'npm-global/bin'].map((name) => mkdir(file(name), { recursive: true })),
    )
    await write(file('package/dist/analysis/measurements/cli.js'), cli)
    await write(
      file('package/dist/index.js'),
      "export const inspect = async () => ({ status: 'open' })\n",
    )
    await write(file('package/AGENTS.md'), '# purejsimage\n')
    await write(
      file('package/package.json'),
      JSON.stringify({
        name: 'purejsimage',
        version: '9.8.7',
        type: 'module',
        bin: { purejsimage: 'dist/analysis/measurements/cli.js' },
        exports: { '.': './dist/index.js' },
        scripts: { preinstall: 'exit 1', postinstall: 'exit 1' },
      }),
    )
    await write(join(project, 'package.json'), '{"name":"project","private":true}')
    await write(join(project, 'AGENTS.md'), 'Our rules.\n')
    tarball = file('purejsimage.tgz')
    expect(run('tar', ['-czf', tarball, 'package']).status).toBe(0)
  })
  afterAll(() => rm(root, { recursive: true, force: true }))

  it('installs the command and the imports, and changes nothing the second time', async () => {
    const first = pinned('--project', project)
    expect(first).toMatchObject({ status: 0 })
    expect(first.stdout).toContain(`Command: ${file('all/bin/purejsimage')}, version 9.8.7`)
    expect(first.stdout).toContain(`Project: ${project} imports version 9.8.7`)
    expect(first.stderr).toContain(`export PATH="${file('all/bin')}:$PATH"`)

    const state = () =>
      ['all', 'project', 'npm-global'].flatMap((name) =>
        globSync(`${name}/**`, { cwd: root }).map(
          (path) => `${path} ${statSync(file(path)).ino} ${statSync(file(path)).mtimeMs}`,
        ),
      )
    const before = state()
    const second = pinned('--project', project)
    expect(second.stdout).toContain('Nothing to install.')
    expect(second.status).toBe(0)
    expect(state()).toEqual(before)

    // The script tried npx in the project. npm install must not write the links to the lock file.
    expect(`${first.stderr}${second.stderr}`).not.toContain('npx')
    expect(readFileSync(join(project, 'AGENTS.md'), 'utf8')).toBe('Our rules.\n')
    run('npm', ['install', '--no-audit', '--no-fund'], undefined, project)
    expect(readFileSync(join(project, 'package-lock.json'), 'utf8')).not.toContain('purejsimage')
    const check = ['--check', '--version', '9.8.7', '--prefix', file('all'), '--project', project]
    const after = install(...check)
    expect(after).toMatchObject({ status: 1 })
    expect(after.stderr).toContain('npm install or npm ci')
  })

  it('stops before it installs something that is not pinned', () => {
    const target = ['--prefix', file('other')]
    const wrong = install('--tarball', tarball, ...target)
    expect(wrong).toMatchObject({ status: 1 })
    expect(wrong.stderr).toContain('Nothing was installed, because the hash is wrong.')
    expect(existsSync(file('other/lib'))).toBe(false)
    const version = install('--version', '9.8.7', ...target)
    expect(version.stderr).toContain('npm view purejsimage@9.8.7 dist.integrity')
    expect(install('--version', '^9', ...target).stderr).toContain('"^9" is not a version.')
    expect(install('--project', file('none')).status).toBe(1)
  })

  it('names the Node.js version that is too old, or missing', async () => {
    const tools = file('tools')
    await mkdir(tools)
    for (const tool of ['cat', 'id', 'sh']) await symlink(onPath(tool), join(tools, tool))
    const missing = run(join(tools, 'sh'), [script], tools)
    expect(missing).toMatchObject({ status: 1 })
    expect(missing.stderr).toContain('There is no node command on the PATH')
    await writeFile(join(tools, 'node'), '#!/bin/sh\necho 20.9.0\n')
    await chmod(join(tools, 'node'), 0o755)
    const old = run(join(tools, 'sh'), [script], tools)
    expect(old).toMatchObject({ status: 1 })
    expect(old.stderr).toContain(`${join(tools, 'node')} is 20.9.0`)
  })
})

describe('files for sandbox hosts', () => {
  it('pin one version with one hash', () => {
    const text = readFileSync(script, 'utf8')
    const version = /^version=(.+)$/mu.exec(text)?.[1] ?? ''
    const integrity = /^integrity=sha512-(.+)$/mu.exec(text)?.[1] ?? ''
    const hex = Buffer.from(integrity, 'base64').toString('hex')
    expect(hex).toMatch(/^[\da-f]{128}$/u)
    const paths = globSync('sandboxes/**/*', { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
    for (const path of [...paths, 'docs/offline-install.md']) {
      const content = readFileSync(path, 'utf8')
      for (const [, found] of content.matchAll(/purejsimage[@-](\d+\.\d+\.\d+)/gu))
        expect(`${path} ${found}`).toBe(`${path} ${version}`)
      for (const [found] of content.matchAll(/\b[\da-f]{128}\b/gu)) expect(found).toBe(hex)
    }
    const feature = 'sandboxes/dev-container/purejsimage'
    expect(readFileSync(`${feature}/purejsimage.sh`, 'utf8')).toBe(text)
    const { options }: { options: { version: { default: string } } } = JSON.parse(
      readFileSync(`${feature}/devcontainer-feature.json`, 'utf8'),
    )
    expect(options.version.default).toBe(version)
  })
})
