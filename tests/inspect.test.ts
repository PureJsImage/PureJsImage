import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { selectionCommand } from '../src/inspect/action-cli.ts'
import {
  inspect,
  openInspection,
  preview as previewBytes,
  readPoint as readBytes,
} from '../src/inspect/index.ts'
import {
  extract,
  inspect as inspectPath,
  openInspection as openPath,
  preview,
  readPoint,
} from '../src/inspect/node.ts'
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
      can: report.can?.map((op) =>
        'options' in op
          ? { ...op, options: { ...op.options, reader: 'gsf' } }
          : 'program' in op
            ? { ...op, program: { ...op.program, open: { reader: 'gsf' } } }
            : op,
      ),
      message: 'Use preview(file, { reader: "gsf" }) for a small picture.',
      next: ['preview', 'INPUT', '--reader', 'gsf', '--output', 'preview.png'],
    })
    expect(await inspect(source, { limits: { maxMetadataBytes: 100 } })).toMatchObject({
      status: 'limit-exceeded',
    })
    expect(ranges).toHaveLength(1)
    const session = await openInspection(source, { limits: { maxExecutionBytes: 4 } })
    expect(session.inspection.next).toBeUndefined()
    expect(session.inspection.message).toContain('maxExecutionBytes')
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
      authority: 'EPSG',
      code: 4326,
      pixelRegistration: 'pixel-is-area',
      pixelToWorld: [0.01, 0, -120, 0, -0.01, 45],
    })
    const albers = new File(
      [
        header,
        'map info = {Albers Equal Area, 1, 1, -936408, 2423902, 28.5, 28.5}\n',
        'projection info = {9, 6378206.4, 6356583.8, 23, -96, 0, 0, 29.5, 45.5, Albers Equal Area}\n',
      ],
      header.name,
    )
    expect(
      (await inspect(albers, { companions: [payload] })).datasets[0]?.spatialReference,
    ).toMatchObject({
      projection: {
        name: 'albers_conical_equal_area',
        parameters: { standard_parallel: [29.5, 45.5], longitude_of_central_meridian: -96 },
      },
    })
    for (const definition of [
      '+proj=aea +lat_1=29.5 +lat_2=45.5 +datum=NAD83',
      'PROJCS["Private",PROJECTION["Albers"],PARAMETER["Standard_Parallel_1",29.5]]',
    ]) {
      const custom = new File(
        [mapped(''), `coordinate system string = {${definition}}\n`],
        header.name,
      )
      const place = (await inspect(custom, { companions: [payload] })).datasets[0]?.spatialReference
      expect(place?.code).toBeUndefined()
      expect(place?.projection).toEqual(
        definition.startsWith('+')
          ? { name: 'aea', parameters: { lat_1: 29.5, lat_2: 45.5 } }
          : { name: 'albers', parameters: { standard_parallel_1: 29.5 } },
      )
    }
    const rotated = mapped(', rotation = 30')
    const pixels = await inspect(rotated, { companions: [payload] })
    expect(pixels.datasets[0]?.spatialReference).toMatchObject({ kind: 'unknown' })
    expect(pixels.datasets[0]?.spatialReference?.pixelToWorld).toBeUndefined()
    expect(pixels.datasets[0]?.width).toBe(3)
    expect(await inspect(rotated, { companions: [payload], reader: 'geo/envi' })).toMatchObject({
      status: 'unsupported',
    })
    expect(await inspect(header, { companions: [new File(['x'], 'pair.bin')] })).toMatchObject({
      status: 'malformed',
    })
  })

  it('samples rows of a large single-level terrain tile and keeps its original extent', async () => {
    const name = 'S03E037.hgt'
    const rows: number[] = []
    const source = {
      size: 3601 * 3601 * 2,
      async read(offset: number, length: number) {
        if (length <= 2048) return new Uint8Array(length)
        expect(length).toBe(7202)
        const row = offset / 7202
        rows.push(row)
        const data = new DataView(new ArrayBuffer(length))
        for (let x = 0; x < 3601; x++) data.setInt16(x * 2, row + x)
        return new Uint8Array(data.buffer)
      },
    }
    expect((await inspect(source, { name })).next).toEqual([
      'preview',
      'INPUT',
      '--output',
      'preview.png',
    ])
    const limited = await inspect(source, { name, limits: { maxWorkingBytes: 4096 } })
    expect(limited.next).toContain('--region')
    const fewerRows = await inspect(source, { name, limits: { maxExecutionReads: 4 } })
    expect(fewerRows.next).toBeUndefined()
    expect(fewerRows.message).toContain('maxExecutionReads')
    expect(rows).toEqual([])
    const result = await preview(source, {
      name,
      width: 4,
      height: 4,
      limits: { maxExecutionReads: 4 },
    })
    expect(rows).toEqual([450, 1350, 2250, 3150])
    expect(result).toMatchObject({
      width: 4,
      height: 4,
      selection: { region: { x: 0, y: 0, width: 3601, height: 3601 } },
      display: { sampling: 'nearest', samples: 16, min: 900, max: 6300, unit: 'm' },
    })
  })

  it('reports the ordinary image budget and avoids suggesting a crop that cannot fit', async () => {
    const png = await readFile('tests/fixtures/apng/valid/slow_animation.png')
    const full = await inspect(png)
    expect(full.limits.maxWorkingBytes).toBe(512 * 1024 * 1024)
    expect(full.next?.[0]).toBe('preview')
    await expect(inspect(png, { limits: { maxWorkingBytes: 1024 ** 3 + 1 } })).rejects.toThrow(
      'maxWorkingBytes cannot exceed 1 GiB',
    )
    // The 4 × 4 RGBA canvas fits in 64 bytes. Each row also has a filter byte.
    const limits = { maxWorkingBytes: 64 }
    const limited = await inspect(png, { limits })
    expect(limited).toMatchObject({ status: 'open', datasets: [{ operations: [] }] })
    expect(limited.next).toBeUndefined()
    expect(limited.message).toContain('maxWorkingBytes')
    await expect(
      preview(png, { limits, region: { x: 0, y: 0, width: 1, height: 1 } }),
    ).rejects.toThrow('maxWorkingBytes')
    expect((await preview(png, { limits: { maxWorkingBytes: 68 } })).width).toBe(4)
    for (const limit of [
      { maxPixels: 15 },
      { maxDecodedBytes: 63 },
      { maxInputBytes: png.length - 1 },
    ]) {
      const result = await inspect(png, { limits: limit })
      expect(result.status).toBe('limit-exceeded')
      expect(result.next).toBeUndefined()
      expect(result.message).toContain(Object.keys(limit)[0])
    }
  })

  it('opens raw JPEG XL, selects container frames and keeps HDR output explicit', async () => {
    const raw = await readFile('tests/fixtures/jpegxl/remediation/gray-alpha-12-8.jxl')
    expect(await inspect(raw)).toMatchObject({
      format: 'JPEG XL codestream',
      reader: { id: 'purejsimage/codecs/jpegxl', version: '2' },
      image: { width: 5, height: 3, bitDepth: 12, hasAlpha: true, orientation: 1 },
      datasets: [{ channels: 2, operations: ['preview'] }],
    })
    const { createImageLibrary } = await import('../src/index.ts')
    const { pngCodec } = await import('../src/codec-entries/png.ts')
    const read = async (bytes: Uint8Array) =>
      (await (await createImageLibrary([pngCodec]).open(bytes)).toRaw()).data
    const pixels = await read((await preview(raw)).bytes)
    // The independent libjxl reference contains interleaved gray and alpha floats.
    const reference = await readFile('tests/fixtures/jpegxl/remediation/gray-alpha-12-8.bin')
    for (let i = 0; i < 15; i++) {
      const gray = Math.round(reference.readFloatBE(8 * i) * 255)
      const alpha = Math.round(reference.readFloatBE(8 * i + 4) * 255)
      expect([...pixels.subarray(4 * i, 4 * i + 4)]).toEqual([gray, gray, gray, alpha])
    }
    const path = 'tests/fixtures/jpegxl/composed-native/gray16-add-animation.jxl'
    expect(await inspectPath(path)).toMatchObject({
      format: 'JPEG XL container',
      image: { animation: { ticksPerSecondNumerator: 10, loops: 0 } },
      datasets: [{ frames: 3 }],
    })
    const second = await preview(path, { frame: 1 })
    expect(second.selection?.fixed).toEqual([{ axis: 'frame', index: 1 }])
    expect(second.bytes).not.toEqual((await preview(path)).bytes)
    await expect(preview(path, { frame: 3 })).rejects.toThrow('frame')
    const hdr = await inspectPath('tests/fixtures/jpegxl/remediation/pq-12.jxl')
    expect(hdr.next).toBeUndefined()
    expect(hdr.message).toContain('hdrOutput')

    // A VarDCT canvas can fit while the coefficient buffers need a larger decoder allowance.
    const still = 'tests/fixtures/jpegxl/practical-progressive/sdr-rgba8.jxl'
    expect((await preview(still, { limits: { maxWorkingBytes: 64 * 64 * 4 } })).width).toBe(64)
    const limits = { maxDecodedBytes: 1024 * 1024 }
    const blocked = await inspectPath(still, { limits })
    expect(blocked.next).toBeUndefined()
    expect(blocked.message).toContain('maxDecodedBytes')
    await expect(preview(still, { limits })).rejects.toThrow('maxDecodedBytes')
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
    const icon = await inspectPath('benchmark/corpus/files/ico-mixed-16-32-256.ico')
    expect(icon.datasets[0]).toMatchObject({ width: 256, height: 256, frames: 1 })
  })

  it.each([
    ['climate.nc', ['temp']],
    ['coordinates.h5', ['coord', 'image', 'mask']],
    ['matrix.mat', ['A', 'B']],
    ['compressed.npz', undefined],
    ['weather.grib2', ['Temperature']],
    // Channels and series can name a person or a sample.
    ['channels.lif', []],
  ])('names the arrays of %s', async (file, expected) => {
    const { datasets } = await inspectPath(`${fixtures}${file}`)
    const names = datasets.flatMap(({ name }) => name ?? [])
    if (expected) expect(names).toEqual(expected)
    else expect(names).toHaveLength(datasets.length)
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
  it('says that a browser cannot open a path', async () => {
    const portable = await import('../src/inspect/index.ts')
    const { openImage } = await import('../src/blocks/index.ts')
    const path: unknown = 'photo.jpg'
    const calls = [portable.inspect, portable.openInspection, portable.preview, openImage]
    for (const call of calls)
      await expect(Reflect.apply(call, undefined, [path])).rejects.toThrow(
        'A browser cannot open a path. Pass a File, Blob, Uint8Array or URL.',
      )
  })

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
      dtype: '<f4',
    })
    const view = new DataView(npy.buffer, npy.byteOffset + npy.length - 12)
    expect([0, 4, 8].map((offset) => view.getFloat32(offset, true))).toEqual([8, Number.NaN, 8])
    const region = { x: 0, y: 1, width: 3, height: 1 }
    const misspelled = Object.assign({ region }, { chanel: 1 })
    await expect(extract(surface, misspelled)).rejects.toThrow(
      'Unknown extract option "chanel". Use channel, region, at,',
    )
    const output = Object.assign({ region }, { output: 'a.npy' })
    await expect(extract(surface, output)).rejects.toThrow('extract returns the file as "npy"')
  })

  it.each([
    ['Node.js', inspectPath, openPath, preview, readPoint],
    ['browsers', inspect, openInspection, previewBytes, readBytes],
  ])('refuses options that it does not know in %s', async (_, look, open, picture, point) => {
    const bytes = encodeGsf({ width: 2, height: 1, values: new Float32Array([1, 2]) })
    const named = { name: 'a.gsf' }
    const limits = Object.assign({ maxPixels: 9 }, { maxPixel: 5 })
    const reader = Object.assign({ dataset: 0 }, { reader: 'gsf' })
    // Without the message, a loop over the pages gets the first page for ever.
    await expect(look(bytes, Object.assign({ datasetStart: 8 }, named))).rejects.toThrow(
      'For the next datasets, give "nextDataset" of the last answer as "dataset".',
    )
    await expect(open(bytes, Object.assign({ readers: 'gsf' }, named))).rejects.toThrow(
      'Unknown openInspection option "readers". Use reader,',
    )
    await expect(picture(bytes, Object.assign({ colormap: 'viridis' }, named))).rejects.toThrow(
      'Unknown preview option "colormap"',
    )
    await expect(point(bytes, Object.assign({ x: 0, y: 0, z: 1 }, named))).rejects.toThrow(
      'Unknown readPoint option "z"',
    )
    await expect(look(bytes, { ...named, limits })).rejects.toThrow(
      'Unknown limit "maxPixel". Valid limits: maxPixels,',
    )
    const session = await open(bytes, named)
    await expect(session.extract(reader)).rejects.toThrow('Give it to openInspection.')
    expect(await session.readPoint({ x: 1, y: 0 })).toMatchObject({ value: 2 })
    await session.close()
  })

  it('asks before picking a band, returns the native coordinate and maps the sheet', async () => {
    const path = `${fixtures}raman.wdf`
    expect((await inspectPath(path)).datasets[0]?.axes[2]).toMatchObject({
      id: 'shift',
      unit: 'cm⁻¹',
    })
    await expect(preview(path)).rejects.toMatchObject({ inspection: { code: 'CHOOSE_PLANE' } })
    const point = await readPoint(path, { channel: 2, x: 1, y: 1 })
    expect(point).toMatchObject({
      value: 25,
      unit: 'counts',
      selection: { fixed: [{ axis: 'shift', index: 2, coordinate: 575, unit: 'cm⁻¹' }] },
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
      await expect(select('--point', '1,0', '--point', '0,0')).rejects.toThrow('Duplicate --point')
      expect(await select('--point', '1,0')).toMatchObject({ value: 2 })
      await symlink(source, `${target}.json`)
      await expect(select('--output', target)).rejects.toThrow('exists already')
      const png = join(dir, 'image.png')
      await selectionCommand('preview', ['--input', source, '--output', png], signal)
      expect((await inspectPath(png)).image?.width).toBe(2)
      await expect(selectionCommand('preview', [source, '--output', png], signal)).rejects.toThrow(
        'exists already',
      )
      expect((await readdir(dir)).sort()).toEqual(['crop.npy.json', 'image.png', 'source.gsf'])
      expect(Uint8Array.from(await readFile(source))).toEqual(encoded)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
