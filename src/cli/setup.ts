import { readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { invalidInput } from '../errors.ts'
import { fileInfo } from '../inspect/node-input.ts'
import { commandArguments, onceEach } from './arguments.ts'

const guide = 'node_modules/purejsimage/AGENTS.md'
const line = `For images, use purejsimage and read ${guide} first.`
const start = '<!-- purejsimage:start -->'
const end = '<!-- purejsimage:end -->'

type Change = 'added' | 'updated' | 'unchanged' | 'removed' | 'missing'

/** The file with the line. A line that a person copied from the website counts too. */
function withLine(text: string): string {
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const block = [start, line, end].join(newline)
  const found = blockIn(text)
  if (found) return text.slice(0, found.from) + block + text.slice(found.to)
  if (text.includes(line)) return text
  const gap = text === '' ? '' : text.endsWith('\n') ? newline : newline + newline
  return text + gap + block + newline
}

/** The file without the block and the empty line before it. */
function withoutLine(text: string): string {
  const found = blockIn(text)
  if (!found) return text
  const before = text.slice(0, found.from).replace(/(\r?\n)\r?\n$/u, '$1')
  return before + text.slice(found.to).replace(/^\r?\n/u, '')
}

function blockIn(text: string) {
  const from = text.indexOf(start)
  const last = text.indexOf(end, from)
  if (from < 0 && last < 0) return undefined
  if (from < 0 || last < 0)
    throw invalidInput(`One of the lines ${start} and ${end} is missing. Remove the other one.`)
  return { from, to: last + end.length }
}

async function readText(path: string) {
  if (!(await fileInfo(path))) return undefined
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(path))
  } catch {
    throw invalidInput(`"${path}" is not a UTF-8 text file.`)
  }
}

/**
 * The files that agents read. Claude Code reads `AGENTS.md` only without a `CLAUDE.md`, so an
 * existing `CLAUDE.md` gets the line too, unless it already takes in `AGENTS.md`.
 */
async function instructionFiles() {
  const agents = await readText('AGENTS.md')
  const files = agents === undefined ? [] : [{ path: 'AGENTS.md', text: agents }]
  for (const path of ['CLAUDE.md', join('.claude', 'CLAUDE.md')]) {
    const text = await readText(path)
    if (text === undefined) continue
    if (agents !== undefined) {
      if (/(?:^|\s)@(?:\.\.?\/)?AGENTS\.md\b/u.test(text)) continue
      if ((await realpath(path)) === (await realpath('AGENTS.md'))) continue
    }
    files.push({ path, text })
  }
  return files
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
  const existing = await instructionFiles()
  const targets =
    existing.length || values.remove ? existing : [{ path: 'AGENTS.md', text: undefined }]
  // Find every problem before the first file changes.
  const edits = targets.map(({ path, text }) => ({
    path,
    text,
    next: values.remove ? withoutLine(text ?? '') : withLine(text ?? ''),
  }))
  const files: { path: string; change: Change }[] = []
  for (const { path, text, next } of edits) {
    let change: Change = 'unchanged'
    if (next !== text) {
      const known = text !== undefined && blockIn(text) !== undefined
      change = values.check ? 'missing' : values.remove ? 'removed' : known ? 'updated' : 'added'
      // Without --check, a file that held only the block goes away with it.
      if (change === 'removed' && next.trim() === '') await rm(path)
      else if (!values.check) await writeFile(path, next)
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
