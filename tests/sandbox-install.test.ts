import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, globSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { chmod, cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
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
function run(
  command: string,
  args: readonly string[],
  path = systemPath,
  cwd = root,
  env: Readonly<Record<string, string>> = {},
) {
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
      ...env,
    },
  })
  return { status, stdout, stderr }
}
const install = (...args: string[]) => run('sh', [script, ...args])
const from = (path: string, ...args: string[]) =>
  install('--tarball', path, '--integrity', sha512(path), ...args)
const pinned = (...args: string[]) => from(tarball, '--prefix', file('all'), ...args)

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

  it('links a project to the version that it installed last', async () => {
    const app = file('app')
    await write(join(app, 'package.json'), '{"private":true}')
    // The package before it, with a file that the new one does not have.
    const text = readFileSync(file('package/package.json'), 'utf8')
    await cp(file('package'), file('before/package'), { recursive: true })
    await write(file('before/package/package.json'), text.replace('9.8.7', '9.8.6'))
    await write(file('before/package/OLD.md'), '')
    await write(
      file('before/package/dist/analysis/measurements/cli.js'),
      cli.replace('9.8.7', '9.8.6'),
    )
    const before = file('before.tgz')
    run('tar', ['-czf', before, '-C', file('before'), 'package'])
    const old = from(before, '--prefix', file('older'), '--project', app)
    expect(old.stdout).toContain(`Project: ${app} imports version 9.8.6`)
    expect(existsSync(join(app, 'node_modules/purejsimage/OLD.md'))).toBe(true)

    const check = ['--check', '--version', '9.8.7', '--prefix', file('all'), '--project', app]
    expect(pinned().status).toBe(0)
    const differs = install(...check)
    expect(differs).toMatchObject({ status: 1 })
    expect(differs.stderr).toContain('imports version 9.8.6, and the command is version 9.8.7')

    expect(pinned('--project', app).stdout).toContain(`Project: ${app} imports version 9.8.7`)
    expect(existsSync(join(app, 'node_modules/purejsimage/OLD.md'))).toBe(false)
    expect(realpathSync(join(app, 'node_modules/.bin/purejsimage'))).toContain(file('all'))
    expect(install(...check).status).toBe(0)

    // A project that lists the package keeps its own version.
    await rm(join(app, 'node_modules'), { recursive: true })
    await cp(file('before/package'), join(app, 'node_modules/purejsimage'), { recursive: true })
    const own = pinned('--project', app)
    expect(own).toMatchObject({ status: 1 })
    await write(join(app, 'package.json'), '{"dependencies":{"purejsimage":"9.8.6"}}')
    expect(pinned('--project', app)).toMatchObject({
      status: 0,
      stdout: expect.stringContaining(`Project: ${app} imports version 9.8.6`),
    })
    // npm can put it into the folder of the workspace above.
    await write(join(app, 'part/package.json'), '{"dependencies":{"purejsimage":"9.8.6"}}')
    const part = pinned('--project', join(app, 'part'))
    expect(part).toMatchObject({ status: 0 })
    expect(part.stdout).toContain('imports version 9.8.6')
  })

  it('replaces a global link that leads nowhere', async () => {
    const global = file('npm-global/bin/purejsimage')
    await rm(global, { force: true })
    await symlink(file('gone'), global)
    const { status, stderr } = pinned()
    expect(status).toBe(0)
    expect(stderr).not.toContain('npx')
    expect(realpathSync(global)).toBe(realpathSync(file('all/bin/purejsimage')))
  })

  it('links one version from the Dev Container Feature, also later', async () => {
    const app = file('container')
    await write(join(app, 'package.json'), '{"private":true}')
    // The Feature runs as root and writes to /usr/local/share.
    const source = 'sandboxes/dev-container/purejsimage'
    await cp(source, file('feature'), { recursive: true })
    const own = readFileSync(`${source}/install.sh`, 'utf8').replaceAll('/usr/local', file('local'))
    await write(file('feature/install.sh'), own)
    expect(pinned().status).toBe(0)
    const path = [file('all/bin'), systemPath].join(delimiter)
    const chosen = { VERSION: '9.8.7', INTEGRITY: sha512(tarball) }
    expect(run('sh', [file('feature/install.sh')], path, root, chosen)).toMatchObject({ status: 0 })
    const later = file('local/share/purejsimage/install.sh')
    const linked = run('sh', [later, '--project', app], path)
    expect(linked).toMatchObject({ status: 0 })
    expect(linked.stdout).toContain(`Project: ${app} imports version 9.8.7`)
    expect(run('sh', [later, '--help']).stdout).toContain('Install purejsimage 9.8.7')
  })

  it('works in a shell with CDPATH', () => {
    const args = [script, '--tarball', tarball, '--integrity', sha512(tarball), '--prefix', 'all']
    const { status, stdout } = run('sh', args, systemPath, root, { CDPATH: root })
    expect(status).toBe(0)
    expect(stdout).toContain('/all/bin/purejsimage, version 9.8.7')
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

  it.skipIf(process.platform === 'win32')(
    'get the next version, but no sentence changes',
    async () => {
      const folder = await mkdtemp(join(tmpdir(), 'purejsimage-pin-'))
      try {
        for (const path of ['sandboxes', 'scripts/pin-sandboxes.ts', 'docs/offline-install.md'])
          await cp(path, join(folder, path), { recursive: true })
        const guide = join(folder, 'docs/offline-install.md')
        const sentence = 'This needs version 0.31.0 or newer.'
        expect(readFileSync(guide, 'utf8')).toContain(sentence)
        for (const [version, letter] of [
          ['0.31.0', 'A'],
          ['0.32.0', 'B'],
        ] as const) {
          const npm = join(folder, 'bin/npm')
          const hash = `${letter.repeat(86)}==`
          await write(npm, `#!/bin/sh\necho sha512-${hash}\n`)
          await chmod(npm, 0o755)
          const { status } = spawnSync(process.execPath, ['scripts/pin-sandboxes.ts', version], {
            cwd: folder,
            env: { PATH: [join(folder, 'bin'), systemPath].join(delimiter) },
          })
          expect(status).toBe(0)
          const text = readFileSync(guide, 'utf8')
          expect(text).toContain(sentence)
          expect(text).toContain(`npm pack purejsimage@${version}`)
          expect(text).toContain(`./purejsimage-${version}.tgz`)
          const read = (path: string) => readFileSync(join(folder, 'sandboxes', path), 'utf8')
          expect(read('install.sh')).toContain(`\nversion=${version}\nintegrity=sha512-${hash}\n`)
          const feature = read('dev-container/purejsimage/devcontainer-feature.json')
          expect(feature).toContain(`"default": "${version}"`)
          const all = globSync('sandboxes/**/*.{sh,ts,yml,json}', { cwd: folder })
          for (const path of all)
            expect(readFileSync(join(folder, path), 'utf8')).not.toContain('0.30.0')
        }
      } finally {
        await rm(folder, { recursive: true, force: true })
      }
    },
  )
})
