// Rebuild the single-series demo from the cached Project007.lif in the guide.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { open, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import {
  dendritesBytes,
  dendritesCompressed,
  dendritesCredit,
  dendritesFile,
  dendritesHash,
} from '../../docs-astro/src/scripts/measurements/conversion-model.ts'
import { bytePlaneRgba } from '../../docs-astro/src/scripts/measurements/conversion-preview.ts'
import { webpCodec } from '../../src/codec-entries/webp.ts'
import { createNodeImageLibrary } from '../../src/node-image.ts'
import { parseXmlDocument, type XmlElement, xmlChild } from '../../src/xml.ts'

const input = process.argv[2]
if (!input) throw Error('Pass the original Project007.lif from Zenodo record 6606445.')
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const file = await open(input, 'r')
// Keep just the prefix through the selected block while hashing the entire file.
const prefix = Buffer.alloc(8_059_997)
try {
  const size = 111_643_445
  assert.equal((await file.stat()).size, size)
  const hash = createHash('sha256')
  let offset = 0
  for await (const chunk of file.createReadStream({ end: size - 1, autoClose: false })) {
    assert(Buffer.isBuffer(chunk))
    hash.update(chunk)
    if (offset < prefix.length) chunk.copy(prefix, offset)
    offset += chunk.length
  }
  assert.equal(offset, size)
  assert.equal(
    hash.digest('hex'),
    'a4bc49b2fb9f1adf3a66872d01e1450db1d898fc7f4d2386aefa28836c2ec419',
  )
} finally {
  await file.close()
}

function child(element: XmlElement, tag: string) {
  const node = xmlChild(element, tag)
  assert(node, `Missing ${tag}`)
  return node
}

const blockStart = 13 + 2 * prefix.readUInt32LE(9)
const xml = prefix.toString('utf16le', 13, blockStart)
const root = parseXmlDocument(xml)
assert.equal(root.attributes.Version, '2')
const project = child(root, 'Element')
const series = child(child(project, 'Children'), 'Element')
assert.equal(series.attributes.Name, 'Cell 1 Dendrites zoom 1.5')
const memory = child(series, 'Memory').attributes
assert.equal(memory.MemoryBlockID, 'MemBlock_2642')
assert.equal(memory.Size, '7340032')

// The original XML includes an operator path and serial numbers. Copy only the
// reviewed ImageDescription and prove it belongs to the first series.
const description = xml.match(/<ImageDescription>.*?<\/ImageDescription>/su)?.[0]
assert(description)
assert.deepEqual(
  parseXmlDocument(description),
  child(child(child(series, 'Data'), 'Image'), 'ImageDescription'),
)
let pos = blockStart
for (const entry of [project, series]) {
  const advertised = child(entry, 'Memory').attributes
  const length = prefix.readUInt32LE(pos + 18) * 2
  assert.equal(prefix.readUInt32LE(pos), 112)
  assert.equal(prefix.readUInt32LE(pos + 4), length + 14)
  assert.equal(prefix.readBigUInt64LE(pos + 9).toString(), advertised.Size)
  assert.equal(prefix.toString('utf16le', pos + 22, pos + 22 + length), advertised.MemoryBlockID)
  pos += 22 + length
  if (entry === project) assert.equal(advertised.Size, '0')
}
assert.equal(pos, 719_965)
assert.equal(
  sha256(prefix.subarray(pos)),
  '3747a10930e3fa5cfa1f8ade4dfa0bb7d4d9b82a95724debfffd1abeea63729d',
)
const header = Buffer.from(
  `<LMSDataContainerHeader Version="2"><!--${dendritesCredit}-->` +
    '<Element Name="dendrites.lif"><Data><Experiment/></Data>' +
    `<Memory Size="0" MemoryBlockID="${child(project, 'Memory').attributes.MemoryBlockID}"/><Children>` +
    `<Element Name="${series.attributes.Name}"><Data><Image>${description}</Image></Data>` +
    `<Memory Size="${memory.Size}" MemoryBlockID="${memory.MemoryBlockID}"/><Children/>` +
    '</Element></Children></Element></LMSDataContainerHeader>',
  'utf16le',
)
const framing = prefix.subarray(0, 13)
framing.writeUInt32LE(header.length + 5, 4)
framing.writeUInt32LE(header.length / 2, 9)
const lif = Buffer.concat([framing, header, prefix.subarray(blockStart)])
assert.equal(lif.byteLength, dendritesBytes)
assert.equal(sha256(lif), '887e69dff733f5c89cd967fdb9e5d135ee4a8dee64844120587728dbc45ec9be')
const gzip = gzipSync(lif, { level: 9 })
assert.equal(gzip.byteLength, dendritesCompressed)
assert.equal(sha256(gzip), dendritesHash)
console.log('LIF', lif.length, sha256(lif))
console.log('Gzip', gzip.length, sha256(gzip))

// Z=3, C=1 in the original Z,C,Y,X byte block. Render with the demo's LUT.
const start = pos + (3 * 4 + 1) * 512 * 512
const rgba = bytePlaneRgba(prefix.subarray(start, start + 512 * 512))
const preview = await createNodeImageLibrary([webpCodec])
  .fromRaw(new Uint8Array(rgba.buffer), { width: 512, height: 512, format: 'rgba8' })
  .webp({ quality: 90 })
  .toUint8Array()
assert.equal(sha256(preview), '1f79c40afff44b620b7eb45cd220aa442033b70ab1b6d8352acfa3a4be07338a')
await writeFile(`docs-astro/public${dendritesFile}`, gzip)
await writeFile('docs-astro/public/demo-data/scientific/leica/dendrites.webp', preview)
console.log('Preview', preview.length, sha256(preview))
