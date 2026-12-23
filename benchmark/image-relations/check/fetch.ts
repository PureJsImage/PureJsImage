import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { type DownloadFetch, downloadPinnedFile } from '../../lib/pinned-download.ts'
import { defaultInputs, pinned } from './inputs.ts'

const hosts: ReadonlySet<string> = new Set([
  'ntrs.nasa.gov',
  'nvlpubs.nist.gov',
  'prd-tnm.s3.amazonaws.com',
  'pubs.usgs.gov',
  'storage.googleapis.com',
  'upload.wikimedia.org',
  'www.artic.edu',
  'www.cl.cam.ac.uk',
])

/** Download the files of `sources.json` that the folder does not have yet. */
export async function fetchFiles(folder: string, list = pinned.files, fetch?: DownloadFetch) {
  let loaded = 0
  for (const { file, url, bytes, sha256 } of list) {
    const destination = join(folder, file)
    if (
      existsSync(destination) &&
      createHash('sha256').update(readFileSync(destination)).digest('hex') === sha256
    )
      continue
    mkdirSync(dirname(destination), { recursive: true })
    await downloadPinnedFile({
      allowedDirectory: dirname(destination),
      allowedHosts: hosts,
      destination,
      expectedSha256: sha256,
      maximumBytes: bytes,
      url,
      ...(fetch ? { fetch } : {}),
    })
    loaded++
  }
  return loaded
}

if (import.meta.main) {
  const folder = resolve(process.argv[2] ?? defaultInputs.files)
  const loaded = await fetchFiles(folder)
  console.log(`${loaded} of ${pinned.files.length} files downloaded to ${folder}.`)
}
