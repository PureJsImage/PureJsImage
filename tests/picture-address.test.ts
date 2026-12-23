import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import {
  convert,
  convertMany,
  explainConvert,
  inspect,
  locate,
  openImage,
  run,
} from '../src/index.ts'
import { extract, preview, readPoint } from '../src/inspect/node.ts'
import { MemorySource } from '../src/source.ts'
import { mixed } from './support/exr.ts'
import { readNpy } from './support/programs/read-values.ts'

const file = 'tests/fixtures/exr/rgb.exr'
const red = { file, channel: 'R' }

it('passes the same channel through inspection, conversion, programs and numeric reads', async () => {
  const picture = { file: mixed(), channel: 'diffuse.R' }
  const value = await readPoint(picture, { x: 1, y: 1 })
  expect(value).toMatchObject({ value: 4, selection: { dataset: 2 } })
  expect((await openImage(picture).pixels()).data[3]).toBe(4)
  expect((await inspect(red)).status).toBe('open')
  const region = { x: 1, y: 1, width: 1, height: 1 }
  expect(readNpy((await extract(picture, { region })).npy).data[0]).toBe(4)
  expect((await preview(red)).selection?.fixed).toHaveLength(1)
  const png = await convert(red, { format: 'png' })
  expect((await convert(file, { channel: 'R', format: 'png' })).bytes).toEqual(png.bytes)
  expect((await convertMany(red, { small: { format: 'png' } })).small.bytes).toEqual(png.bytes)
  expect((await explainConvert(red, { format: 'png' })).width).toBe(png.width)
  expect((await convert(picture, { format: 'npy', region })).width).toBe(1)
})

it('rejects choices in two places before reading either picture', async () => {
  const a = { file: 'missing', dataset: 0 }
  const double = /address.*dataset.*options.*channel/
  expect(() => openImage(a, { channel: 'R' })).toThrow(double)
  for (const call of [
    () => convert(a, { channel: 'R' }),
    () => preview(a, { channel: 0 }),
    () => extract(a, { channel: 0 }),
    () => readPoint(a, { channel: 0, x: 1, y: 1 }),
    () => locate(red, { in: a, whole: { channel: 'R' } }),
    () => locate(a, { in: red, part: { channel: 'R' } }),
  ])
    await expect(call()).rejects.toThrow(double)
  await expect(inspect(red, { dataset: 0 })).rejects.toThrow(/address.*channel.*options.*dataset/)
})

it('keeps second files outside saved programs, including a named axis and path', async () => {
  const bytes = Uint8Array.from(readFileSync(file))
  const first = openImage(red)
  for (const source of [
    file,
    bytes,
    bytes.buffer,
    new Blob([bytes]),
    new File([bytes], 'test.exr'),
    new MemorySource(bytes),
  ]) {
    const chain = first.compare({ with: { file: source, channel: 'R' } })
    expect(chain.toJSON().steps[0]).toMatchObject({
      compare: { with: { open: { file: 'with', channel: 'R' } } },
    })
    expect((await chain.table()).row(0).different).toBe(0)
  }
  const saved = first.compare({ with: red }).toJSON()
  expect((await run(file, saved, { inputs: { with: bytes } }).table()).row(0).different).toBe(0)
  expect((await first.overlay({ with: red }).pixels()).components).toHaveLength(3)
})

it('keeps single channel samples and distinguishes pictures from measured values', async () => {
  const data = await openImage('tests/fixtures/exr/0-f4.exr').pixels()
  expect(data.sampleType).toBe('float32')
  expect(data.data[1]).toBeCloseTo(0.13)
  const rgb = await openImage(file).pixels()
  expect(Array.from(rgb.data)).toEqual([255, 188, 0, 188, 99, 0])
  expect(rgb.report).toContain('0 EV')
  const dng = 'tests/fixtures/dng/sensor.dng'
  const sensor = { file: dng, dataset: 0 }
  expect((await openImage(dng).pixels()).report).toContain('Developed DNG')
  expect((await preview(dng)).reader).toBe('purejsimage/codecs/dng-raw')
  expect((await preview(sensor)).reader).toBe('purejsimage/dng')
  expect((await convert(sensor, { format: 'png' })).report).toContain('sensor values')
  expect(readNpy((await convert(dng, { format: 'npy' })).bytes).data[1]).toBe(1041)
})
