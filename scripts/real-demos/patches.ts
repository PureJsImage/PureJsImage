// Opt in with the original archive. No downloads during a build or test.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { open, readFile, writeFile } from 'node:fs/promises'
import { buffer } from 'node:stream/consumers'
import { ZipArchive } from 'archiver'
import { openZipArchive } from '../../src/archive/zip.ts'
import { MemorySource } from '../../src/source.ts'

const path = process.argv[2]
if (!path) throw new Error('Pass the path to Stardist.zip from Zenodo 7949940.')
const file = await open(path, 'r')
const bytes = Buffer.alloc(53_531_881)
try {
  assert.equal((await file.stat()).size, bytes.length)
  for (let pos = 0; pos < bytes.length; ) {
    const { bytesRead } = await file.read(bytes, pos, bytes.length - pos, pos)
    assert(bytesRead > 0)
    pos += bytesRead
  }
} finally {
  await file.close()
}
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
assert.equal(hash(bytes), 'd01ac95c92c987f2e027947c219c7790160c59eee2650c4710ee4784ba277101')
const source = await openZipArchive(new MemorySource(bytes), {
  maxEntries: 100,
  maxMemberBytes: 4 * 1024 * 1024,
  maxTotalDecodedBytes: 256 * 1024 * 1024,
})
const name = 'cell migration R1 - Position 58_XY1562686154_Z0_T00_C1-image76.tif'
const signal = await source.read(`Stardist/Test - Images/${name}`)
const labels = await source.read(`Stardist/Test - Masks/${name}`)
assert.equal(hash(signal), 'ff48004dcf6236a6bdc16e92d978064cdfd2dcdab8412feab638614343f77fd3')
assert.equal(hash(labels), 'd679cf9ed4db76481cb16eabd24588095f19c7ef979fc9ec3327dbcc95e55884')

const folder = new URL('../../docs-astro/public/demo-data/scientific/patches/', import.meta.url)
const archive = new ZipArchive({ zlib: { level: 9 } })
const date = new Date('1980-01-01T00:00:00Z')
archive.append(Buffer.from(signal), { name: 'signal.tif', date })
archive.append(Buffer.from(labels), { name: 'labels.tif', date })
archive.append(await readFile(new URL('SOURCES.md', folder)), { name: 'SOURCES.md', date })
const [output] = await Promise.all([buffer(archive), archive.finalize()])
assert.equal(hash(output), 'dfcb416f46d6181836c934788cd3e088bddd131e363e326d83367d8bca1ee61b')
await writeFile(new URL('image76.zip', folder), output)
console.log(output.length, hash(output))
