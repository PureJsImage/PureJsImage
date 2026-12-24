import type { BigIntStats } from 'node:fs'
import { open, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { invalidInput } from '../errors.ts'
import { fileInfo } from '../inspect/node-input.ts'
import { commandArguments, onceEach } from './arguments.ts'

const guide = 'node_modules/purejsimage/AGENTS.md'
const line = `For images, use purejsimage and read ${guide} first.`
const start = '<!-- purejsimage:start -->'
const end = '<!-- purejsimage:end -->'

type Change = 'added' | 'updated' | 'unchanged' | 'removed' | 'missing'

/** The file with the line. A line that a person copied from the website counts too. */
function withLine(text: string, found: ReturnType<typeof blockIn>): string {
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const block = [start, line, end].join(newline)
  if (found) return text.slice(0, found.from) + block + text.slice(found.to)
  if (text.split(/\r?\n/u).includes(line)) return text
  const gap = text === '' ? '' : text.endsWith('\n') ? newline : newline + newline
  return text + gap + block + newline
}

/** The file without the block and the empty line before it. */
function withoutLine(text: string, found: ReturnType<typeof blockIn>): string {
  if (!found) return text
  const before = text.slice(0, found.from).replace(/(\r?\n)\r?\n$/u, '$1')
  return before + text.slice(found.to).replace(/^\r?\n/u, '')
}

/** Never guess which lines belong to us after a conflicting edit or merge. */
function blockIn(path: string, text: string) {
  const from = text.indexOf(start)
  const last = text.indexOf(end)
  if (from < 0 && last < 0) return undefined
  const to = last + end.length
  const body = text.slice(from + start.length, last)
  if (
    from < 0 ||
    last < from ||
    text.lastIndexOf(start) !== from ||
    text.lastIndexOf(end) !== last ||
    (from !== 0 && text[from - 1] !== '\n') ||
    !/^\r?\n[^\r\n]+\r?\n$/u.test(body) ||
    !body.trim() ||
    (to !== text.length && !/^\r?\n/u.test(text.slice(to)))
  )
    throw invalidInput(
      `Check the PureJsImage markers in "${path}". Expected one pair on separate lines around one instruction.`,
    )
  return { from, to }
}

interface Instruction {
  path: string
  info?: BigIntStats
  text: string
  block?: ReturnType<typeof blockIn>
  keep?: boolean
}

async function instruction(path: string, info: BigIntStats): Promise<Instruction> {
  if (!info.isFile() || info.nlink !== 1n)
    throw invalidInput(`"${path}" must be a regular file with no links.`)
  const bytes = await readFile(path)
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw invalidInput(`"${path}" is not a UTF-8 text file.`)
  }
  return { path, info, text, block: blockIn(path, text) }
}

function importsAgents({ path, text }: Instruction) {
  for (const match of text.matchAll(/(?:^|\s)@((?:\.\.?\/)*AGENTS\.md)(?=\s|$)/gu)) {
    if (match[1] && resolve(dirname(path), match[1]) === resolve('AGENTS.md')) return true
  }
  return false
}

/**
 * The files that agents read. Claude Code reads `AGENTS.md` only without a `CLAUDE.md`, so an
 * existing `CLAUDE.md` gets the line too, unless it already takes in `AGENTS.md`.
 */
async function instructionFiles(remove: boolean) {
  const folder = await fileInfo('.claude')
  if (folder && !folder.isDirectory())
    throw invalidInput('Expected a real .claude directory with no links.')
  const info = await fileInfo('AGENTS.md')
  const agents = info && (await instruction('AGENTS.md', info))
  const files = agents ? [agents] : []
  for (const path of ['CLAUDE.md', join('.claude', 'CLAUDE.md')]) {
    const stat = await fileInfo(path)
    if (!stat) continue
    if (stat.isSymbolicLink()) {
      if (
        !agents ||
        (await realpath(path).catch(() => undefined)) !== (await realpath(agents.path))
      )
        throw invalidInput(`"${path}" may only link to this project's AGENTS.md.`)
      agents.keep = true
      continue
    }
    const file = await instruction(path, stat)
    if (agents && importsAgents(file)) {
      agents.keep = true
      // An import added later must not hide an old block from --remove.
      if (!remove || !file.block) continue
    }
    files.push(file)
  }
  if (!files.length && !remove) files.push({ path: 'AGENTS.md', text: '' })
  return files
}

/** Open without truncating, then check that this is still the file we read. */
async function save({ path, info, keep }: Instruction, next: string) {
  if (!info) return writeFile(path, next, { flag: 'wx' })
  const file = await open(path, 'r+')
  try {
    const now = await file.stat({ bigint: true })
    if (
      now.dev !== info.dev ||
      now.ino !== info.ino ||
      now.ctimeNs !== info.ctimeNs ||
      now.nlink !== 1n
    )
      throw invalidInput(`"${path}" changed during setup. Check the file and try again.`)
    if (!next && !keep) return await rm(path)
    await file.writeFile(next)
    await file.truncate(Buffer.byteLength(next))
  } finally {
    await file.close()
  }
}

/** `purejsimage setup`: point the coding agents of this project to the installed guide. */
export async function setupCommand(args: string[]) {
  const { values, positionals, tokens } = commandArguments('setup', args, {
    check: { type: 'boolean' },
    remove: { type: 'boolean' },
  })
  onceEach(tokens)
  if (positionals.length) throw invalidInput('Run purejsimage setup in the folder of your project.')
  if (values.check && values.remove) throw invalidInput('Choose --check or --remove.')
  if (!values.remove && !(await fileInfo(guide)))
    throw invalidInput(
      `This folder has no ${guide}. Run npm install purejsimage in your project first, and run setup in the folder that has node_modules.`,
    )
  // Validate all targets and markers before the first file changes.
  const targets = await instructionFiles(Boolean(values.remove))
  const files: { path: string; change: Change }[] = []
  for (const target of targets) {
    const { path, text, block } = target
    const next = values.remove ? withoutLine(text, block) : withLine(text, block)
    let change: Change = 'unchanged'
    if (next !== text) {
      change = values.check ? 'missing' : values.remove ? 'removed' : block ? 'updated' : 'added'
      if (!values.check) await save(target, next)
    }
    files.push({ path, change })
  }
  return {
    schemaVersion: 1,
    files,
    line,
    ...(files.some(({ change }) => change === 'missing') ? { exitCode: 1 } : {}),
  }
}
