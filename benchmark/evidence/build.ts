// Makes the files of a task and their true values, and keeps both in a cache outside of git.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { type Browser, chromium } from 'playwright'
import sharp from 'sharp'
import { longList, newEdition } from './make/books.ts'
import * as catalogs from './make/catalogs.ts'
import { run } from './make/document.ts'
import { corrected, fourLabs, standby } from './make/folders.ts'
import { bigMap } from './make/map.ts'
import { mixedFolder, scans } from './make/paper.ts'
import type { Maker } from './make/reports.ts'
import * as reports from './make/reports.ts'
import { longerIds, prompt, type Task, type TaskId, tasks } from './tasks.ts'
import type { Truth } from './truth.ts'

const root = resolve(import.meta.dirname, '../..')
const cache = process.env.EVIDENCE_CACHE ?? join(root, '.cache/evidence-tasks')
const python = process.env.EVIDENCE_PYTHON ?? 'python3'
const hashFile = (id: TaskId) =>
  join(import.meta.dirname, longerIds.includes(id) ? 'longer-hashes.json' : 'hashes.json')

const measured =
  (id: TaskId): Maker =>
  async (_, folder) => {
    const script = join(import.meta.dirname, 'make/data.py')
    const truth: Truth = JSON.parse(run(python, ['-I', script, id, root, folder]).toString())
    return truth
  }
const makers: Readonly<Record<TaskId, Maker>> = {
  standby,
  'four-labs': fourLabs,
  'long-list': longList,
  'new-edition': newEdition,
  corrected,
  'big-map': bigMap,
  'mixed-folder': mixedFolder,
  scans,
  fans: reports.fans,
  amplifiers: reports.amplifiers,
  chargers: reports.chargers,
  transmitters: reports.transmitters,
  pumps: reports.pumps,
  heaters: reports.heaters,
  drives: reports.drives,
  lamps: reports.lamps,
  'forty-reports': reports.folderOf40,
  editions: reports.editions,
  'raman-wood': measured('raman-wood'),
  'raman-stage': measured('raman-stage'),
  'height-region': measured('height-region'),
  'scan-direction': measured('scan-direction'),
  'field-cube': measured('field-cube'),
  'missing-samples': measured('missing-samples'),
  'bead-stack': measured('bead-stack'),
  'photos-saved-again': catalogs.savedAgain,
  'photos-scaled': catalogs.scaled,
  'photos-small-change': catalogs.smallChange,
  'catalog-moved': catalogs.catalogMoved,
  'catalog-mirrored': catalogs.catalogMirrored,
  'catalog-twins': catalogs.catalogTwins,
  'catalog-large': catalogs.catalogLarge,
}

function first(command: string, args: readonly string[], pattern: RegExp) {
  const { stdout, stderr, error } = spawnSync(command, args, { encoding: 'utf8' })
  if (error) throw new Error(`${command} is needed to make the files`, { cause: error })
  return pattern.exec(`${stdout}${stderr}`)?.[1] ?? 'unknown'
}
let known: Readonly<Record<string, string>> | undefined
/** The programs that decide which bytes come out. */
export function versions() {
  known ??= {
    chrome: first('google-chrome', ['--version'], /([\d.]+)/),
    ghostscript: first('gs', ['--version'], /([\d.]+)/),
    poppler: first('pdftoppm', ['-v'], /version ([\d.]+)/),
    python: first(python, ['--version'], /([\d.]+)/),
    ...Object.fromEntries(
      ['numpy', 'scipy', 'PIL', 'reportlab'].map((name) => {
        const show = `import ${name}; print(getattr(${name}, '__version__', None) or ${name}.Version)`
        return [name, first(python, ['-I', '-c', show], /([\d.]+)/)]
      }),
    ),
    sharp: sharp.versions.sharp ?? 'unknown',
    libvips: sharp.versions.vips ?? 'unknown',
  }
  return known
}

export interface Built {
  /** The files that an agent gets. */
  readonly files: string
  readonly truth: Truth
}
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
export function filesIn(folder: string) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
    .sort()
}
const hashesOf = (folder: string) =>
  Object.fromEntries(filesIn(folder).map((name) => [name, hash(readFileSync(join(folder, name)))]))

let browser: Browser | undefined
export async function closeBrowser() {
  await browser?.close()
  browser = undefined
}

interface Hashes {
  readonly versions: Readonly<Record<string, string>>
  readonly files: Readonly<Record<string, Readonly<Record<string, string>>>>
}
/** Makes a task once. The key of the cache changes with the scripts and with the versions of the programs. */
export async function build(id: TaskId, otherVersions = false): Promise<Built> {
  const scripts = join(import.meta.dirname, 'make')
  const recipe = filesIn(scripts).map((name) => readFileSync(join(scripts, name), 'utf8'))
  const stamp = hash(JSON.stringify([versions(), recipe])).slice(0, 12)
  const target = join(cache, `${id}-${stamp}`)
  const files = join(target, 'files')
  if (!existsSync(target)) {
    mkdirSync(cache, { recursive: true })
    const fresh = mkdtempSync(join(cache, 'new-'))
    const scratch = mkdtempSync(join(tmpdir(), 'evidence-'))
    try {
      mkdirSync(join(fresh, 'files'))
      browser ??= await chromium.launch({ channel: 'chrome' })
      const truth = await makers[id]({ browser, python, scratch }, join(fresh, 'files'))
      checkUnits(id, truth)
      writeFileSync(join(fresh, 'truth.json'), JSON.stringify(truth))
      try {
        renameSync(fresh, target)
      } catch (error) {
        // Another process made the same files in the meantime. The hashes below check them.
        if (!existsSync(target)) throw error
      }
    } finally {
      rmSync(fresh, { recursive: true, force: true })
      rmSync(scratch, { recursive: true, force: true })
    }
  }
  if (!otherVersions) checkHashes(id, files)
  const truth: Truth = JSON.parse(readFileSync(join(target, 'truth.json'), 'utf8'))
  return { files, truth }
}
/** An answer can only have the unit that the text asks for. */
function checkUnits(id: TaskId, truth: Truth) {
  const { names, units = {} }: Task = tasks[id]
  for (const { name, unit } of truth.values)
    if (!(name in names) || (unit !== undefined) !== name in units)
      throw new Error(`The text of ${id} does not ask for ${name} with the unit ${unit}`)
}
function checkHashes(id: TaskId, files: string) {
  const wanted: Hashes = JSON.parse(readFileSync(hashFile(id), 'utf8'))
  if (JSON.stringify(hashesOf(files)) === JSON.stringify(wanted.files[id])) return
  const now = versions()
  const other = Object.keys(now).filter((name) => now[name] !== wanted.versions[name])
  const why = other.length
    ? `Other versions made them: ${other.map((name) => `${name} ${now[name]} and not ${wanted.versions[name]}`).join(', ')}. The true values come from the same run, so the task still works. Add --other-versions to go on, and do not mix the results with those of other files.`
    : 'The scripts changed. Look at the files, then run the command `hashes`.'
  throw new Error(`The files of ${id} are not the ones in hashes.json. ${why}`)
}
export async function writeHashes(ids: readonly TaskId[]) {
  const files: Record<string, Readonly<Record<string, string>>> = {}
  for (const id of ids) files[id] = hashesOf((await build(id, true)).files)
  const first = ids[0]
  if (!first) throw new Error('No tasks to hash')
  writeFileSync(hashFile(first), `${JSON.stringify({ versions: versions(), files }, null, 2)}\n`)
}

/** Gives out one task: its files and TASK.md. The truth stays in the cache. */
export async function stage(id: TaskId, folder: string, otherVersions = false) {
  const { files } = await build(id, otherVersions)
  if (existsSync(folder) && readdirSync(folder).length) throw new Error(`${folder} is not empty`)
  cpSync(files, folder, { recursive: true })
  writeFileSync(join(folder, 'TASK.md'), prompt(id))
}
