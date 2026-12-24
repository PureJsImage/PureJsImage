import { deflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { inspectionLimits } from '../src/inspect/limits.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { drawn } from './helpers/pdf-read.ts'

const packed = (dict: string, data: Uint8Array) =>
  streamObject(`${dict}/Filter/FlateDecode`, deflateSync(data).toString('latin1'))

it('names the limit of a page and lets the caller raise it', async () => {
  const layers = pageFile('0 0 100 100 re f '.repeat(300))
  await expect(drawn(layers, { limits: { maxPageSteps: 1_000_000 } })).rejects.toThrow(
    'This page reaches the work limit of 1,000,000 drawing steps. Draw a smaller region or width, or raise maxPageSteps in "limits".',
  )
  expect((await drawn(layers, { limits: { maxPageSteps: 5_000_000 } })).at(50, 50)).toBe(0)
  // A smaller region does not help when the commands themselves are too many.
  const commands = pageFile('q Q '.repeat(20000))
  await expect(drawn(commands, { limits: { maxPageSteps: 1_000_000 } })).rejects.toThrow(
    'This page reaches the work limit of 1,000,000 drawing steps. Raise maxPageSteps in "limits".',
  )
  const dashes = pageFile('[.01] 0 d 0 0 m 100 100 l S')
  await expect(drawn(dashes, { limits: { maxPageSteps: 100_000 } })).rejects.toThrow(/work limit/)
  expect((await drawn(dashes)).notes).toEqual([])
  const marks = pageFile('1 1 2 2 re f '.repeat(3000))
  await expect(drawn(marks, { limits: { maxWorkingBytes: 1 << 20 } })).rejects.toThrow(
    'This page needs more than its limit of 1,048,576 working bytes. Draw a smaller region or width, or raise maxWorkingBytes in "limits".',
  )
  await drawn(marks, { limits: { maxWorkingBytes: 4 << 20 } })
  expect(inspectionLimits({ maxPageSteps: 5 }).maxPageSteps).toBe(5)
  expect(() => inspectionLimits({ maxPageSteps: 0 })).toThrow(/maxPageSteps/)
})

it('reads long lists of drawing commands within the memory limit', async () => {
  const code = Buffer.alloc(9 << 20, ' ')
  code.write('1 0 0 rg 0 0 100 100 re f ', code.length - 40)
  const file = pageFile('/F Do', '/XObject<</F 5 0 R>>', [
    packed('/Subtype/Form/BBox[0 0 100 100]', code),
  ])
  expect((await drawn(file)).at(50, 50)).toBe(0xff0000)
  await expect(drawn(file, { limits: { maxWorkingBytes: 8 << 20 } })).rejects.toThrow(
    /8,388,608 working bytes.*maxWorkingBytes/,
  )
  // Up to an eighth of the limit is free. The drawing itself needs almost all of it here.
  const full = pageFile(`${'1 1 2 2 re f '.repeat(20000)}${' '.repeat(700_000)}`)
  expect((await drawn(full, { limits: { maxWorkingBytes: 8 << 20 } })).at(1, 98)).toBe(0)
})

it('draws a scan of 25 million bits, and skips a picture that is too large with a note', async () => {
  const row = new Uint8Array(625).fill(255, 0, 250)
  const bits = new Uint8Array(625 * 5000)
  for (let y = 0; y < 5000; y++) bits.set(row, y * 625)
  const scan = packed(
    '/Subtype/Image/Width 5000/Height 5000/BitsPerComponent 1/ColorSpace/DeviceGray',
    bits,
  )
  const huge = streamObject(
    '/Subtype/Image/Width 20000/Height 20000/BitsPerComponent 8/ColorSpace/DeviceGray',
    '',
  )
  const page = await drawn(
    pageFile(
      'q 100 0 0 100 0 0 cm /X Do Q q 20 0 0 20 0 0 cm /H Do Q',
      '/XObject<</X 5 0 R/H 6 0 R>>',
      [scan, huge],
    ),
  )
  expect([page.at(39, 5), page.at(40, 5), page.at(10, 95)]).toEqual([0xffffff, 0, 0xffffff])
  expect(page.notes).toEqual([
    {
      kind: 'Picture skipped. It has 20000 x 20000 pixels. Draw the page at a smaller width, or take the picture as a figure.',
      count: 1,
      box: { x: 0, y: 80, width: 20, height: 20 },
    },
  ])
})
