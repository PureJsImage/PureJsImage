import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { link, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { downloadPinnedFile } from '../../benchmark/lib/pinned-download.ts'
import { FileSource } from '../../src/node-source.ts'

const range = '226757905-227004965'
const apple = 'https://zenodo.org/api/records/20719557/files/'
const inputs = {
  'hela-record.bin': {
    url: 'https://zenodo.org/records/15789575/files/SNOM%20-%20HeLa.zip?download=1',
    size: 247_061,
    sha256: 'd90f526342ee15e3b4de6d03d3708558bdc26903fe7d829ca93859ff335c1be1',
  },
  'square.hdr': {
    url: `${apple}square.hdr/content`,
    size: 991,
    sha256: 'f3265d442f40fb2c06130a5e02482d323f7582b6d9fe90e12a60cf8580ad733c',
  },
  square: {
    url: `${apple}square/content`,
    size: 1_966_080,
    sha256: 'd8613fd203822c09b4b079c6966ba3a8824a379c3cfb9a2902a7bf5e14b8a7ee',
  },
}

function hasCode(error: unknown, code: string) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

async function download(cache: string, name: keyof typeof inputs) {
  const { url, size, sha256 } = inputs[name]
  const partial = name === 'hela-record.bin'
  const stage = await mkdtemp(join(cache, '.raster-'))
  const destination = join(stage, name)
  try {
    await downloadPinnedFile({
      allowedDirectory: stage,
      allowedHosts: new Set(['zenodo.org']),
      destination,
      expectedSha256: sha256,
      maximumBytes: size,
      url,
      fetch: async (target, init) => {
        const response = await fetch(target, {
          ...init,
          headers: {
            ...init.headers,
            'accept-encoding': 'identity',
            ...(partial ? { range: `bytes=${range}` } : {}),
          },
          signal: AbortSignal.timeout(45_000),
        })
        if (response.ok) {
          const valid = partial
            ? response.status === 206 &&
              response.headers.get('content-range') === `bytes ${range}/1018979977`
            : response.status === 200
          if (!valid) {
            await response.body?.cancel()
            throw new Error(`Unexpected download range for ${name}`)
          }
        }
        return response
      },
    })
    // Only expose a complete file. If another rebuild won, verify its bytes below.
    await link(destination, join(cache, name)).catch((error: unknown) => {
      if (!hasCode(error, 'EEXIST')) throw error
    })
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

export async function readRasterInput(cache: string, name: keyof typeof inputs) {
  const { size, sha256 } = inputs[name]
  const path = join(cache, name)
  const source = await FileSource.open(path).catch(async (error: unknown) => {
    if (!hasCode(error, 'ENOENT')) throw error
    await download(cache, name)
    return FileSource.open(path)
  })
  assert.equal(source.size, size, `Unexpected size for ${name}`)
  const bytes = await source.read(0, size)
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    sha256,
    `Checksum mismatch for ${name}`,
  )
  return bytes
}
