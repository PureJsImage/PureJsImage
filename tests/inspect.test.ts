import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { selectionCommand } from '../src/inspect/action-cli.ts'
import { inspect, openInspection } from '../src/inspect/index.ts'
import { extract, inspect as inspectPath, preview, readPoint } from '../src/inspect/node.ts'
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
    expect(await inspect(new Blob([Uint8Array.from(encoded)]), { reader: 'gsf' })).toEqual({
      ...report,
      next: ['preview', 'INPUT', '--reader', 'gsf', '--output', 'preview.png'],
    })
    expect(await inspect(source, { limits: { maxMetadataBytes: 100 } })).toMatchObject({
      status: 'limit-exceeded',
    })
    expect(ranges).toHaveLength(1)
    const session = await openInspection(source, { limits: { maxExecutionBytes: 4 } })
    const point = { x: 99, y: 99 }
    await expect(session.preview()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const pending = session.readPoint(point)
    await expect(session.readPoint(point)).rejects.toThrow('busy')
    expect((await pending).reads).toMatchObject({ bytes: 4, reads: 1 })
    await expect(
      session.readPoint({ ...point, signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect((await session.readPoint(point)).value).toBe(0)
    expect(ranges.slice(1)).toEqual([
      [0, 2048],
      [encoded.length - 4, 4],
      [encoded.length - 4, 4],
    ])
    await session.close()
    await expect(session.readPoint(point)).rejects.toThrow('closed')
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

  it('keeps polar gates and rays explicit in inspection, previews and native selections', async () => {
    const file = join(fixtures, 'radar.ar2v')
    const result = await inspectPath(file)
    expect(result.datasets[0]?.axes.map((a) => a.id)).toEqual(['azimuth', 'range'])
    await expect(preview(file)).rejects.toMatchObject({ inspection: { code: 'CHOOSE_PLANE' } })
    const axes = ['range', 'azimuth'] as const
    const thumb = await preview(file, { axes })
    expect(thumb).toMatchObject({ width: 6, height: 4, selection: { axes } })
    expect(await readPoint(file, { x: 2, y: 1, axes })).toMatchObject({
      position: [
        { axis: 'range', coordinate: 2625, unit: 'm' },
        { axis: 'azimuth', coordinate: 0.5, unit: 'degree' },
      ],
      value: 90,
    })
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
    expect(ready.datasets[0]?.spatialReference).toBeUndefined()
    const mapped = (extra: string) =>
      new File(
        [header, `map info = {Geographic Lat/Lon, 1, 1, -120, 45, 0.01, 0.01, WGS-84${extra}}\n`],
        header.name,
      )
    const geo = await inspect(mapped(''), { companions: [payload] })
    expect(geo.datasets[0]?.spatialReference).toEqual({
      kind: 'geographic',
      pixelRegistration: 'pixel-is-area',
      pixelToWorld: [0.01, 0, -120, 0, -0.01, 45],
    })
    const rotated = mapped(', rotation = 30')
    const pixels = await inspect(rotated, { companions: [payload] })
    expect(pixels.datasets[0]?.spatialReference).toBeUndefined()
    expect(pixels.datasets[0]?.width).toBe(3)
    expect(await inspect(rotated, { companions: [payload], reader: 'geo/envi' })).toMatchObject({
      status: 'unsupported',
    })
    expect(await inspect(header, { companions: [new File(['x'], 'pair.bin')] })).toMatchObject({
      status: 'malformed',
    })
  })

  it('recommends a bounded region for a large single-level terrain tile', async () => {
    const source = {
      size: 3601 * 3601 * 2,
      async read(_offset: number, length: number) {
        expect(length).toBeLessThanOrEqual(2048)
        return new Uint8Array(length)
      },
    }
    const result = await inspect(source, { name: 'S03E037.hgt' })
    expect(result.next).toEqual([
      'preview',
      'INPUT',
      '--region',
      '1544,1544,512,512',
      '--output',
      'preview.png',
    ])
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
    const thermal = await inspectPath(`${fixtures}camera.flir.jpg`)
    expect(thermal.datasets.map((d) => d.id)).toEqual(['thermal', 'preview', 'visible'])
  })

  it('separates unknown bytes, broken data, and an explicit opt-in', async () => {
    const pgm = text('P5\n1 1\n255\nA')
    const reader = (await inspect(pgm)).reader?.id
    if (!reader) throw new Error('No Netpbm reader')
    expect((await preview(pgm, { reader })).width).toBe(1)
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

describe('select, preview and extract', () => {
  it('keeps the plane origin for crops across OME-TIFF files', async () => {
    const primary = `${fixtures}a.ome.tif`
    for (const z of [0, 1]) {
      const point = await readPoint(primary, { at: { z }, x: 1, y: 1 })
      expect(point.value).toBe(4 + z * 100)
    }
    const { npy } = await extract(primary, {
      at: { z: 1 },
      region: { x: 0, y: 1, width: 2, height: 1 },
    })
    expect([...npy.slice(-2)]).toEqual([103, 104])
  })

  it('keeps signed, constant and invalid samples separate from palette choices', async () => {
    const surface = encodeGsf({
      width: 3,
      height: 2,
      values: [-9, 0, 1, 8, Number.NaN, 8],
      valueUnit: 'm',
    })
    const a = await preview(surface, { palette: 'grayscale' })
    const point = await readPoint(surface, { x: 0, y: 0 })
    const b = await preview(surface, { palette: 'viridis', range: [-10, 10] })
    expect(a.display).toMatchObject({ method: 'percentile', finite: 5, min: -9, max: 8, unit: 'm' })
    expect(b.bytes).not.toEqual(a.bytes)
    expect(point).toMatchObject({ value: -9, valid: true, unit: 'm' })
    expect(await readPoint(surface, { x: 0, y: 0 })).toEqual(point)
    expect(await readPoint(surface, { x: 1, y: 1 })).toMatchObject({ value: 'NaN', valid: false })
    expect((await inspect(surface)).datasets[0]?.axes[0]?.calibration).toEqual(['format-default'])
    await expect(preview(surface, { region: { x: 1, y: 1, width: 1, height: 1 } })).rejects.toThrow(
      'no finite',
    )
    expect(
      (await preview(surface, { region: { x: 2, y: 1, width: 1, height: 1 } })).display,
    ).toMatchObject({ min: 4, max: 12 })
    const { npy, sidecar } = await extract(surface, { region: { x: 0, y: 1, width: 3, height: 1 } })
    expect(JSON.parse(sidecar)).toMatchObject({
      shape: [1, 3],
      axes: [
        { id: 'y', start: 1 },
        { id: 'x', start: 0 },
      ],
      dtype: '>f4',
    })
    const view = new DataView(npy.buffer, npy.byteOffset + npy.length - 12)
    expect([view.getFloat32(0), view.getFloat32(4), view.getFloat32(8)]).toEqual([8, Number.NaN, 8])
  })

  it('asks before picking a band, returns the native coordinate and maps the sheet', async () => {
    const path = `${fixtures}raman.wdf`
    await expect(preview(path)).rejects.toMatchObject({ inspection: { code: 'CHOOSE_PLANE' } })
    const point = await readPoint(path, { channel: 2, x: 1, y: 1 })
    expect(point).toMatchObject({
      value: 25,
      unit: 'counts',
      selection: { fixed: [{ axis: 'shift', index: 2, coordinate: 575 }] },
    })
    const sheet = await preview(path, {
      width: 60,
      height: 40,
      contactSheet: { count: 3 },
      range: [0, 40],
    })
    expect(sheet.sheet?.normalization).toBe('shared')
    expect(sheet.sheet?.cells.map((cell) => cell.label)).toEqual(['shift=0', 'shift=2', 'shift=3'])
    expect(sheet.sheet?.cells[1]?.selection.fixed).toEqual(point.selection.fixed)
    const stack = `${fixtures}channels.lif`
    expect(await readPoint(stack, { x: 2, y: 1, at: { z: 1 }, channel: 2 })).toMatchObject({
      value: 112.25,
    })
    await expect(preview(`${fixtures}positions.ome.tif`)).rejects.toMatchObject({
      inspection: { code: 'CHOOSE_DATASET' },
    })
  })

  it('chooses a matching overview, keeps crop coordinates and checks limits before reading a plane', async () => {
    const path = 'tests/fixtures/cog/subifd-deflate-rotated.tif'
    const small = await preview(path, { width: 12, height: 12 })
    expect(small.selection?.level).toBe(1)
    const crop = await preview(path, {
      width: 10,
      height: 10,
      region: { x: 12, y: 3, width: 4, height: 3 },
    })
    expect(crop).toMatchObject({
      width: 4,
      height: 3,
      selection: { level: 0, region: { x: 12, y: 3 } },
    })
    await expect(preview(path, { limits: { maxWorkingBytes: 32 } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(preview(path, { height: 0 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('publishes complete outputs without replacing originals or existing sidecars', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'inspect-'))
    try {
      const signal = new AbortController().signal
      const source = join(dir, 'source.gsf')
      const encoded = encodeGsf({ width: 2, height: 1, values: [1, 2] })
      await writeFile(source, encoded)
      const target = join(dir, 'crop.npy')
      const select = (...args: string[]) => selectionCommand('extract', [source, ...args], signal)
      await expect(select('--point', '1,0', '--point', '0,0')).rejects.toThrow('duplicate')
      expect(await select('--point', '1,0')).toMatchObject({ value: 2 })
      await symlink(source, `${target}.json`)
      await expect(select('--output', target)).rejects.toThrow('new output')
      const png = join(dir, 'image.png')
      await selectionCommand('preview', ['--input', source, '--output', png], signal)
      expect((await inspectPath(png)).image?.width).toBe(2)
      await expect(selectionCommand('preview', [source, '--output', png], signal)).rejects.toThrow(
        'new output',
      )
      expect((await readdir(dir)).sort()).toEqual(['crop.npy.json', 'image.png', 'source.gsf'])
      expect(Uint8Array.from(await readFile(source))).toEqual(encoded)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
