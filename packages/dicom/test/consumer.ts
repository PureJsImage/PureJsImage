import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  type DicomFrame,
  type DicomValues,
  dicomToImages,
  openDicom,
  type Picture,
} from '@purejsimage/dicom'

/** A CT of 4 x 2 pixels that starts at -1024 HU and grows by 100. */
function dicomOf() {
  const chunks: Buffer[] = []
  const element = (group: number, tag: number, vr: string, value: Buffer | string | number) => {
    let bytes = typeof value === 'number' ? Buffer.alloc(2) : Buffer.from(value)
    if (typeof value === 'number') bytes.writeUInt16LE(value)
    if (bytes.length % 2) bytes = Buffer.concat([bytes, Buffer.from(vr === 'UI' ? '\0' : ' ')])
    const long = vr === 'OW' || vr === 'OB'
    const head = Buffer.alloc(long ? 12 : 8)
    head.writeUInt16LE(group)
    head.writeUInt16LE(tag, 2)
    head.write(vr, 4, 'latin1')
    if (long) head.writeUInt32LE(bytes.length, 8)
    else head.writeUInt16LE(bytes.length, 6)
    return Buffer.concat([head, bytes])
  }
  const ct = '1.2.840.10008.5.1.4.1.1.2'
  const meta = Buffer.concat([
    element(2, 1, 'OB', Buffer.from([0, 1])),
    element(2, 2, 'UI', ct),
    element(2, 3, 'UI', '1.2.3'),
    element(2, 0x10, 'UI', '1.2.840.10008.1.2.1'),
    element(2, 0x12, 'UI', '1.2.3.4'),
  ])
  const size = Buffer.alloc(4)
  size.writeUInt32LE(meta.length)
  const pixels = Buffer.alloc(16)
  for (let i = 0; i < 8; i++) pixels.writeUInt16LE(100 * i, 2 * i)
  chunks.push(Buffer.alloc(128), Buffer.from('DICM'), element(2, 0, 'UL', size), meta)
  chunks.push(
    element(8, 0x16, 'UI', ct),
    element(8, 0x18, 'UI', '1.2.3'),
    element(8, 0x60, 'CS', 'CT'),
  )
  chunks.push(element(0x10, 0x10, 'PN', 'Doe^Jane'), element(0x28, 2, 'US', 1))
  chunks.push(element(0x28, 4, 'CS', 'MONOCHROME2'), element(0x28, 0x10, 'US', 2))
  chunks.push(element(0x28, 0x11, 'US', 4), element(0x28, 0x100, 'US', 16))
  chunks.push(element(0x28, 0x101, 'US', 16), element(0x28, 0x102, 'US', 15))
  chunks.push(element(0x28, 0x103, 'US', 0), element(0x28, 0x1050, 'DS', '-624'))
  chunks.push(element(0x28, 0x1051, 'DS', '801'), element(0x28, 0x1052, 'DS', '-1024'))
  chunks.push(element(0x28, 0x1053, 'DS', '1'), element(0x7fe0, 0x10, 'OW', pixels))
  return Buffer.concat(chunks)
}

test('a frame becomes a PNG with the window of the file', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'purejsimage-dicom-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const path = join(folder, 'scan.dcm')
  await writeFile(path, dicomOf())

  const pictures: Picture[] = []
  for await (const picture of dicomToImages(path)) pictures.push(picture)
  assert.deepEqual(
    pictures.map(({ width, height, mimeType }) => [width, height, mimeType]),
    [[4, 2, 'image/png']],
  )
  assert.match(String(pictures[0]?.notes[0]), /window .*center -624 and width 801/)
  const dicom = await openDicom(path)
  t.after(() => dicom.close())
  const [frame]: readonly DicomFrame[] = dicom.frames
  assert.deepEqual([frame?.window?.center, dicom.unit, dicom.tags.Modality], [-624, 'HU', 'CT'])
  const values: DicomValues = await dicom.values(0)
  // A type that the package cannot find would be `any`. Then this line does not compile.
  const typed: 0 extends 1 & DicomValues ? never : true = true
  assert(typed)
  assert.deepEqual([...values.data].slice(0, 3), [-1024, -924, -824])
  assert.doesNotMatch(JSON.stringify(dicom), /Doe/)
  await assert.rejects(dicom.toImage(1), /This DICOM has no frame 1/)
})
