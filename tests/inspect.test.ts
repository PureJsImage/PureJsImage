import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { inspect } from '../src/inspect/index.ts'
import { inspect as inspectPath } from '../src/inspect/node.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'

const fixtures = 'tests/fixtures/scientific-containers/'
const text = (value: string) => new TextEncoder().encode(value)

describe('portable file inspection', () => {
  it('shares a short prefix, strips names, honors budgets and propagates cancellation', async () => {
    const encoded = encodeGsf({
      width: 100,
      height: 100,
      values: new Float32Array(10000),
      title: 'private sample',
      xReal: 1,
      yReal: 2,
      xyUnit: 'm',
    })
    const ranges: number[][] = []
    const source = {
      size: encoded.length,
      async read(offset: number, length: number) {
        ranges.push([offset, length])
        return encoded.subarray(offset, offset + length)
      },
    }
    const report = await inspect(source, { name: 'private.txt' })
    expect(ranges).toEqual([[0, 2048]])
    expect(report).toMatchObject({
      status: 'open',
      reader: { id: 'purejsimage/gsf' },
      verified: 'metadata',
      datasets: [{ width: 100, height: 100, sampleType: 'float32' }],
    })
    expect(JSON.stringify(report)).not.toContain('private')
    expect(await inspect(new Blob([Uint8Array.from(encoded)]), { reader: 'gsf' })).toEqual(report)
    expect(await inspect(source, { limits: { maxMetadataBytes: 100 } })).toMatchObject({
      status: 'limit-exceeded',
    })
    expect(ranges).toHaveLength(1)
    const controller = new AbortController()
    await expect(
      inspect(
        {
          size: encoded.length,
          async read() {
            controller.abort()
            return encoded.slice(0, 2048)
          },
        },
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('exposes a verified ENVI header, requires a unique companion, and keeps units unknown', async () => {
    const header = new File(
      [
        text(
          'ENVI\nsamples = 3\nlines = 2\nbands = 2\nheader offset = 0\nfile type = ENVI Standard\ndata type = 2\ninterleave = bsq\nbyte order = 0\nwavelength = {450, 600}\n',
        ),
      ],
      'pair.hdr',
    )
    const payload = new File([new Uint8Array(24)], 'pair.bin')
    const partial = await inspect(header)
    expect(partial).toMatchObject({
      status: 'missing-companion',
      verified: 'header',
      datasets: [{ width: 3, height: 2, channels: 2, operations: [] }],
    })
    expect(
      await inspect(header, { companions: [payload, new File([payload], 'pair')] }),
    ).toMatchObject({ status: 'ambiguous', code: 'MULTIPLE_COMPANIONS' })
    const ready = await inspect(header, { companions: [payload] })
    expect(ready.status).toBe('open')
    expect(ready.datasets[0]?.axes[2]?.coordinates).toEqual({
      type: 'lookup',
      first: 450,
      last: 600,
    })
    expect(ready.datasets[0]?.axes[2]?.unit).toBeUndefined()
    expect(await inspect(header, { companions: [new File(['x'], 'pair.bin')] })).toMatchObject({
      status: 'malformed',
    })
  })

  it('verifies shared containers and nested stores, and never guesses a geographic reference', async () => {
    for (const [name, reader] of [
      ['imagej.tif', 'tiff'],
      ['a.ome.tif', 'ome-tiff'],
      ['camera.flir.jpg', 'flir'],
      ['velox-stream.emd', 'velox-emd'],
      ['simulation.emd', 'ncem-emd'],
      ['coordinates.h5', 'hdf5'],
      ['sample-v2.zarr', 'zarr'],
    ] as const) {
      const result = await inspectPath(fixtures + name)
      expect(result, name).toMatchObject({
        status: 'open',
        reader: { id: `purejsimage/${reader}` },
      })
      expect(result.datasets[0]?.spatialReference?.authority).toBeUndefined()
    }
    const cog = await inspectPath('tests/fixtures/cog/subifd-deflate-rotated.tif')
    expect(cog.datasets[0]?.spatialReference).toMatchObject({
      code: 32618,
      pixelToWorld: [2, 0.5, 100, -0.25, -2, 200],
    })
    const isolated = await inspect(await readFile(`${fixtures}a.ome.tif`), { name: 'orphan.tif' })
    expect(isolated.status).toBe('missing-companion')
    const slide = await inspectPath('tests/fixtures/aperio-cmu-1-small-region.svs')
    expect(slide.reader?.id).toBe('purejsimage/aperio-svs')
    expect(slide.reads?.bytes).toBeLessThan(slide.byteLength / 2)
  })

  it('separates unknown bytes, broken data, and an explicit opt-in', async () => {
    for (const input of [new Uint8Array(48), text('<root><measurement/></root>')]) {
      const info = await inspect(input, { name: 'unknown.xml' })
      expect(info.status).toBe('unsupported')
      expect(info.reader).toBeUndefined()
    }
    const malformed = await inspect(text('Gwyddion Simple Field 1.0\nXRes = 4'))
    expect(malformed).toMatchObject({ status: 'malformed', code: 'TRUNCATED_INPUT' })
    const heic = text('\0\0\0\x14ftypheic\0\0\0\0mif1')
    expect(await inspect(heic)).toMatchObject({
      status: 'recognized',
      code: 'EXPLICIT_OPT_IN',
      datasets: [],
    })
  })
})
