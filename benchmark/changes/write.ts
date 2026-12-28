// The programs that write PDF files for the pairs.
import { spawnSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function run(command: string, args: readonly string[]) {
  // Ubuntu lets Ghostscript keep its temporary files in /tmp only.
  const env = command === 'gs' ? { ...process.env, TMPDIR: '/tmp' } : process.env
  const { status, signal, stderr, error } = spawnSync(command, args, { env, maxBuffer: 1 << 28 })
  if (error) throw error
  if (status !== 0) throw new Error(`${command}: ${signal ?? stderr.toString().slice(-1500)}`)
}

export const throughGhostscript = (from: string, out: string) =>
  run('gs', ['-q', '-dBATCH', '-dNOPAUSE', '-sDEVICE=pdfwrite', `-sOutputFile=${out}`, from])

const python = process.env.CHANGES_PYTHON ?? 'python3'
export function runPython(job: unknown, scratch: string) {
  const file = join(scratch, 'job.json')
  writeFileSync(file, JSON.stringify(job))
  run(python, ['-I', join(import.meta.dirname, 'flow.py'), file])
}

/** Starts Chrome when the first file needs it. */
let browser: import('playwright').Browser | undefined
export async function chrome() {
  const { chromium } = await import('playwright')
  browser ??= await chromium.launch({ channel: 'chrome' })
  return browser
}
export const closeBrowser = () => browser?.close()

/** The page names its photos as files, so it is opened from a file too. */
export async function fromHtml(html: string, out: string) {
  const page = await (await chrome()).newPage()
  const file = `${out}.html`
  writeFileSync(file, html)
  await page.goto(pathToFileURL(file).href, { waitUntil: 'load' })
  await page.pdf({ path: out, preferCSSPageSize: true, printBackground: true })
  await page.close()
  rmSync(file)
}
