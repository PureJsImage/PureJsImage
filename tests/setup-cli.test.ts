import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { link, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const cli = resolve('src/analysis/measurements/cli.ts')
const line = 'For images, use purejsimage and read node_modules/purejsimage/AGENTS.md first.'
const block = `<!-- purejsimage:start -->\n${line}\n<!-- purejsimage:end -->\n`
let project = ''
let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'purejsimage-setup-'))
  project = join(root, 'project')
  await mkdir(join(project, 'node_modules/purejsimage'), { recursive: true })
  await writeFile(join(project, 'node_modules/purejsimage/AGENTS.md'), '# purejsimage\n')
})
afterEach(() => rm(root, { recursive: true, force: true }))

const write = (name: string, text: string | Uint8Array) => writeFile(join(project, name), text)
const read = (name: string) => readFile(join(project, name), 'utf8')
function setup(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, 'setup', ...args], {
    cwd: project,
    encoding: 'utf8',
    timeout: 15000,
  })
  const answer: unknown = JSON.parse(stdout || stderr)
  return { status, answer }
}
const changed = (path: string, change: string) => ({
  status: 0,
  answer: { files: [{ path, change }] },
})

describe('purejsimage setup', () => {
  it('creates AGENTS.md, changes nothing the second time and takes it out again', async () => {
    expect(setup('--check')).toMatchObject({ status: 1 })
    expect(existsSync(join(project, 'AGENTS.md'))).toBe(false)
    expect(setup()).toMatchObject(changed('AGENTS.md', 'added'))
    expect(await read('AGENTS.md')).toBe(block)
    expect(setup()).toMatchObject(changed('AGENTS.md', 'unchanged'))
    expect(setup('--check')).toMatchObject(changed('AGENTS.md', 'unchanged'))
    expect(setup('--remove')).toMatchObject(changed('AGENTS.md', 'removed'))
    expect(existsSync(join(project, 'AGENTS.md'))).toBe(false)
  })

  it('keeps the rest of a file, with its line endings', async () => {
    const rules = '\uFEFF# Rules\r\n\r\nUse tabs.\r\n'
    await write('CLAUDE.md', rules)
    expect(setup()).toMatchObject(changed('CLAUDE.md', 'added'))
    expect(await read('CLAUDE.md')).toBe(`${rules}\r\n${block.replaceAll('\n', '\r\n')}`)
    expect(existsSync(join(project, 'AGENTS.md'))).toBe(false)
    setup('--remove')
    expect(await read('CLAUDE.md')).toBe(rules)
  })

  it('replaces an old line in place and accepts one that a person copied', async () => {
    await write('AGENTS.md', `Before\n${block.replace(line, 'Old line')}After\n`)
    expect(setup('--check')).toMatchObject({ status: 1 })
    expect(setup()).toMatchObject(changed('AGENTS.md', 'updated'))
    expect(await read('AGENTS.md')).toBe(`Before\n${block}After\n`)
    await write('AGENTS.md', `# Rules\n${line}\n`)
    expect(setup()).toMatchObject(changed('AGENTS.md', 'unchanged'))
  })

  it('writes to both files, but not to a CLAUDE.md that takes in AGENTS.md', async () => {
    await write('AGENTS.md', '# Rules\n')
    await write('CLAUDE.md', '# Claude\n')
    expect(setup()).toMatchObject({
      answer: { files: [{ path: 'AGENTS.md' }, { path: 'CLAUDE.md', change: 'added' }] },
    })
    await write('CLAUDE.md', '@AGENTS.md\n')
    expect(setup()).toMatchObject(changed('AGENTS.md', 'unchanged'))
    await rm(join(project, 'CLAUDE.md'))
    await symlink('AGENTS.md', join(project, 'CLAUDE.md'))
    expect(setup()).toMatchObject(changed('AGENTS.md', 'unchanged'))
  })

  it('changes no file when it cannot finish', async () => {
    await write('AGENTS.md', '# Rules\n')
    await write('CLAUDE.md', '<!-- purejsimage:start -->\n')
    expect(setup()).toMatchObject({ status: 1, answer: { error: { code: 'INVALID_INPUT' } } })
    await write('CLAUDE.md', Uint8Array.of(0xff, 0xfe, 0x41))
    expect(setup()).toMatchObject({ status: 1, answer: { error: { code: 'INVALID_INPUT' } } })
    expect(setup('--check', '--remove')).toMatchObject({ status: 1 })
    await rm(join(project, 'CLAUDE.md'))
    await rm(join(project, 'node_modules'), { recursive: true })
    expect(setup()).toMatchObject({ status: 1, answer: { error: { code: 'INVALID_INPUT' } } })
    expect(await read('AGENTS.md')).toBe('# Rules\n')
  })

  it.each([
    ['nested markers', `<!-- purejsimage:start -->\nOld line\n## Deployment\n${block}`],
    ['two blocks', block + block],
    ['an extra closing marker', `<!-- purejsimage:end -->\n${block}`],
    ['inline markers', `Example: ${block}`],
    ['extra instructions', block.replace(line, `${line}\nKeep this rule.`)],
  ])('rejects %s before editing either file', async (_, text) => {
    const original = block.replace(line, 'Old line')
    await write('AGENTS.md', original)
    await write('CLAUDE.md', text)
    for (const args of [[], ['--check'], ['--remove']]) {
      expect(setup(...args)).toMatchObject({
        status: 1,
        answer: { error: { code: 'INVALID_INPUT' } },
      })
      expect(await read('AGENTS.md')).toBe(original)
      expect(await read('CLAUDE.md')).toBe(text)
    }
  })

  it.each(['AGENTS.md', 'CLAUDE.md', '.claude', 'hard link'])(
    'refuses a shared file through %s before any edits',
    async (target) => {
      const shared = join(root, 'CLAUDE.md')
      const original = block.replace(line, 'Old line')
      await writeFile(shared, original)
      if (target !== 'AGENTS.md') await write('AGENTS.md', original)
      if (target === 'hard link') await link(shared, join(project, 'CLAUDE.md'))
      else if (target === '.claude') await symlink(root, join(project, target), 'dir')
      else await symlink(shared, join(project, target))
      for (const args of [[], ['--remove']]) {
        expect(setup(...args)).toMatchObject({
          status: 1,
          answer: { error: { code: 'INVALID_INPUT' } },
        })
        expect(await read('AGENTS.md')).toBe(original)
        expect(await readFile(shared, 'utf8')).toBe(original)
      }
    },
  )

  it('leaves an empty AGENTS.md in place when CLAUDE.md links to it', async () => {
    await write('AGENTS.md', '')
    const alias = join(project, 'CLAUDE.md')
    await symlink('AGENTS.md', alias)
    expect(setup()).toMatchObject(changed('AGENTS.md', 'added'))
    expect(setup('--remove')).toMatchObject(changed('AGENTS.md', 'removed'))
    expect(await readlink(alias)).toBe('AGENTS.md')
    expect(await read('CLAUDE.md')).toBe('')
    expect(setup()).toMatchObject(changed('AGENTS.md', 'added'))
  })

  it('resolves imports from the file containing them and matches whole paths', async () => {
    await mkdir(join(project, '.claude'))
    await write('AGENTS.md', block)
    await write('CLAUDE.md', '@../AGENTS.md\n@AGENTS.md.example\n')
    await write('.claude/CLAUDE.md', '@AGENTS.md\n')
    expect(setup('--check')).toMatchObject({ status: 1 })
    expect(setup().status).toBe(0)
    expect(await read('CLAUDE.md')).toContain(block)
    expect(await read('.claude/CLAUDE.md')).toContain(block)
    await write('CLAUDE.md', '@./AGENTS.md\n')
    await write('.claude/CLAUDE.md', '@../AGENTS.md\n')
    expect(setup('--check')).toMatchObject(changed('AGENTS.md', 'unchanged'))
    expect(setup('--remove')).toMatchObject(changed('AGENTS.md', 'removed'))
    expect(await read('AGENTS.md')).toBe('')
  })

  it('removes a block even when the file has since imported AGENTS.md', async () => {
    await write('AGENTS.md', '# Project\n')
    await write('CLAUDE.md', '# Claude\n')
    expect(setup().status).toBe(0)
    await write('CLAUDE.md', `@AGENTS.md\n${await read('CLAUDE.md')}`)
    expect(setup('--remove').status).toBe(0)
    expect(await read('CLAUDE.md')).toBe('@AGENTS.md\n# Claude\n')
    expect(await read('AGENTS.md')).toBe('# Project\n')
  })
})
