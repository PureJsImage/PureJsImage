import { expect, it } from 'vitest'
import {
  openEdax,
  spectrumIn,
  sum,
  windowMap,
} from '../docs-astro/src/scripts/measurements/alloy-data.ts'
import { examplePair } from '../examples/registered-measurements/sample.ts'

it('compares two detector rectangles without registration and keeps the SPC separate', async () => {
  const { spd, spc } = examplePair()
  // The separately stored spectrum need not equal the spatial sum.
  new DataView(spc.buffer).setUint32(3840, 123, true)
  const signal = new AbortController().signal
  const files = [new File([spc], 'map.spc'), new File([spd], 'map.spd')]
  const map = await openEdax(files, signal)
  expect([map.width, map.height, map.bins, map.origin, map.step]).toEqual([5, 4, 2, 1, 0.5])
  expect([...map.stored]).toEqual([123, 210])
  const a = spectrumIn(map, { x: 2, y: 1, width: 2, height: 2 })
  const b = spectrumIn(map, { x: 4, y: 3, width: 1, height: 1 })
  expect([...a]).toEqual([704, 44])
  expect([...b]).toEqual([341, 20])
  expect(sum(windowMap(map, 0, 1))).toBe(3420)
  expect(sum(windowMap(map, 1, 2))).toBe(210)
  expect(sum(windowMap(map, 0, 2))).toBe(3630)
  await expect(openEdax(files.slice(1), signal)).rejects.toThrow(/matching SPC/)
  await expect(openEdax(files, AbortSignal.abort())).rejects.toThrow()
})

it('includes every uint8 spectrum across block and row boundaries', async () => {
  const { spd, spc } = examplePair()
  const width = 65
  const bins = 2
  const bytes = new Uint8Array(1068 + width * 2 * bins)
  bytes.set(spd.subarray(0, 1068))
  const header = new DataView(bytes.buffer)
  header.setUint32(20, width * 2, true)
  header.setUint32(24, width, true)
  header.setUint32(28, 2, true)
  header.setUint32(36, 1, true)
  for (let i = 0; i < width * 2; i++) bytes.set([i, 1], 1068 + i * bins)
  const map = await openEdax(
    [new File([bytes], 'test.spd'), new File([spc], 'test.spc')],
    new AbortController().signal,
  )
  expect([...spectrumIn(map, { x: 63, y: 1, width: 2, height: 1 })]).toEqual([257, 2])
  expect(windowMap(map, 0, 1)).toEqual(Uint32Array.from({ length: width * 2 }, (_, i) => i))
})
