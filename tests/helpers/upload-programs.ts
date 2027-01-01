import { execFile } from 'node:child_process'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { exampleCode } from '../../docs-astro/src/scripts/upload-worker/program.ts'
import {
  defaults,
  type Host,
  hosts,
  type Settings,
} from '../../docs-astro/src/scripts/upload-worker/settings.ts'
import { stagedPackage } from '../../scripts/stage-package.ts'

const formats = ['webp', 'jpeg', 'avif'] as const
type Upload = { kind: 'jpeg' | 'heic' | 'svg' | 'cut'; format: Settings['format'] }
/** The pictures and formats of the upload page that need another program. */
export const uploads: Upload[] = [
  ...formats.map((format) => ({ kind: 'jpeg' as const, format })),
  ...formats.map((format) => ({ kind: 'heic' as const, format })),
  { kind: 'svg', format: 'webp' },
  { kind: 'cut', format: 'webp' },
]

export function pictureFor(kind: Upload['kind'], dir: string) {
  if (kind !== 'svg') {
    const file = { jpeg: 'sideways.jpg', heic: 'galaxy.heic', cut: 'cut.jpg' }[kind]
    return resolve('docs-astro/public/demo-data/upload', file)
  }
  const drawing = join(dir, 'drawing.svg')
  writeFileSync(
    drawing,
    '<svg width="600" height="400"><circle cx="300" cy="200" r="180" fill="red"/></svg>',
  )
  return drawing
}

/** Save the programs of the page for each choice in a folder that has the built package. */
export function savePrograms(
  dir: string,
  { kind, format }: Upload,
  choices: readonly Pick<Settings, 'metadata' | 'limit'>[],
) {
  // A link needs no npm. CI also sees which files of the package a program reads.
  mkdirSync(join(dir, 'node_modules'))
  symlinkSync(stagedPackage, join(dir, 'node_modules/purejsimage'), 'dir')
  writeFileSync(join(dir, 'run.mjs'), runner)
  return choices.map((choice, index) => {
    const settings: Settings = {
      ...defaults,
      ...choice,
      format,
      heic: kind === 'heic',
      svg: kind === 'svg',
      partial: kind === 'cut',
    }
    const folder = join(dir, String(index))
    mkdirSync(folder)
    for (const host of hosts)
      writeFileSync(join(folder, `${host}.mjs`), exampleCode(settings, host))
    return { folder, settings }
  })
}

// Each program works in its own folder, as if it was started there. The event, the request and the
// storage are local. A picture that is refused leaves its error code.
const runner = `
import { readFileSync, writeFileSync } from 'node:fs'
const [, , input, host, ...folders] = process.argv
const body = readFileSync(input)
for (const folder of folders) {
  process.chdir(folder)
  try {
    const program = await import(folder + '/' + host + '.mjs')
    if (host === 'Lambda') {
      const copies = await program.handler({ image: body.toString('base64') })
      for (const [name, copy] of Object.entries(copies))
        writeFileSync(host + '-' + name, Buffer.from(copy.image, 'base64'))
    } else if (host === 'Worker') {
      const request = new Request('https://example.org/', { method: 'POST', body })
      const reply = await program.default.fetch(request)
      if (!reply.ok) throw Object.assign(Error(await reply.text()), { code: reply.status })
      for (const [name, copy] of await reply.formData())
        writeFileSync(host + '-' + name, new Uint8Array(await copy.arrayBuffer()))
    }
  } catch (error) {
    writeFileSync(host + '-error', String(error.code ?? error.stack))
  }
}
`

/** Run the programs of one host in one process. Workers get the web build of the package. */
export async function runPrograms(
  dir: string,
  host: Exclude<Host, 'Browser'>,
  input: string,
  folders: readonly string[],
) {
  await promisify(execFile)(process.execPath, [
    ...(host === 'Worker' ? ['--conditions=browser'] : []),
    join(dir, 'run.mjs'),
    input,
    host,
    ...folders,
  ])
}
