import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { convertCommand } from '../src/convert/cli.ts'
import { inspect, openView } from '../src/index.ts'
import { selectionCommand } from '../src/inspect/action-cli.ts'
import { openInspection, preview } from '../src/inspect/node.ts'
import { twoPages } from './helpers/pdf.ts'

const file = 'tests/fixtures/dng/sensor.dng'

it('uses the sensor when a DNG address selects a component', async () => {
  const view = await openView({ file, component: 0 }, { maxEdge: 64 })
  try {
    expect(view.overview.range?.[0]).toBeGreaterThanOrEqual(1024)
  } finally {
    await view.close()
  }
  await expect(openView({ file, component: 1 })).rejects.toThrow(/component/iu)
})

it('keeps the sensor in the suggested command even for one dataset', async () => {
  const { next } = await inspect({ file, dataset: 0 })
  expect(next).toEqual(['preview', 'INPUT', '--dataset', '0', '--output', 'preview.png'])
})

it('stops reading cached pictures when the caller cancels the view', async () => {
  const controller = new AbortController()
  const view = await openView(file, { maxEdge: 64, signal: controller.signal })
  try {
    const tiles = view.tiles()
    controller.abort(new Error('Stop reading'))
    await expect(view.zoom(view.overview.region)).rejects.toThrow('Stop reading')
    await expect(tiles[Symbol.asyncIterator]().next()).rejects.toThrow('Stop reading')
  } finally {
    await view.close()
  }
})

it('stops a JPEG 2000 tile in the middle and gives the reason of the signal', async () => {
  const photo = 'benchmark/corpus/files/jp2/wikimedia-blue-marble-openjpeg-lossless.jp2'
  const controller = new AbortController()
  const reason = new Error('The person closed the page')
  const start = performance.now()
  const opening = openView(photo, { signal: controller.signal })
  // The whole picture is one tile, and its decoder does not wait for anything.
  setTimeout(() => controller.abort(reason), 300)
  await expect(opening).rejects.toBe(reason)
  expect(performance.now() - start).toBeLessThan(2500)
})

it('counts the tokens of the enlarged picture before making a small tile', async () => {
  const view = await openView(file, { maxEdge: 96 })
  try {
    const tiles = view.tiles()
    expect(tiles.count).toBe(1)
    for await (const tile of tiles) expect(tiles.tokens).toBe(tile.tokens)
  } finally {
    await view.close()
  }
})

it('reports a bad page choice without calling a valid file malformed', async () => {
  const pdf = twoPages()
  await expect(inspect({ file: pdf, page: 3 })).rejects.toThrow(/1 through 2/)
  await expect(inspect({ file: pdf, page: 1, dataset: 0 })).rejects.toThrow(/either/)
  await expect(inspect({ file, page: 1 })).rejects.toThrow(/only for PDF/)
})

it('checks the requested level before recommending a plane', async () => {
  const pyramid = 'tests/fixtures/program-checks/levels.tif'
  await expect(inspect(pyramid, { level: 99 })).rejects.toThrow(/level/iu)
  expect((await inspect(pyramid, { level: 1 })).selection?.level).toBe(1)
})

it('accepts a named OpenEXR channel in the convert command', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'view-channel-'))
  try {
    const input = 'tests/fixtures/exr/rgb.exr'
    const output = join(folder, 'red.npy')
    const result = await convertCommand(
      [input, output, '--channel', 'R'],
      new AbortController().signal,
    )
    expect(result).toMatchObject({ recipe: { channel: 'R' } })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('asks for a page or figure when a command receives a PDF with two scans', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'view-pages-'))
  try {
    const input = join(folder, 'scans.pdf')
    const image = join(folder, 'page.png')
    await writeFile(input, twoPages())
    const { signal } = new AbortController()
    const choice = { status: 'choice-needed', code: 'CHOOSE_DATASET' }
    expect(await convertCommand([input, image], signal)).toMatchObject(choice)
    expect(await selectionCommand('preview', [input, '--output', image], signal)).toMatchObject(
      choice,
    )
    expect(
      await selectionCommand('extract', [input, '--output', join(folder, 'page.npy')], signal),
    ).toMatchObject(choice)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('keeps a page or dataset for later reads unless the call picks another', async () => {
  const scans = await openInspection(twoPages(), { page: 2 })
  try {
    const point = { x: 0, y: 0, component: 0 }
    expect((await scans.readPoint(point)).value).toBe(255)
    expect((await scans.extract()).selection.page).toBe(2)
    expect((await scans.readPoint({ ...point, dataset: 0 })).value).toBe(0)
    expect((await scans.preview()).selection?.page).toBe(2)
  } finally {
    await scans.close()
  }
  const sensor = await openInspection(file, { dataset: 0 })
  try {
    expect((await sensor.preview()).reader).toBe('purejsimage/dng')
  } finally {
    await sensor.close()
  }
})

it('reports the first figure on the selected page in the file numbering', async () => {
  const address = { file: twoPages(), page: 2 }
  expect((await preview(address)).selection).toMatchObject({ page: 2, dataset: 1 })
})

it('refuses conflicting choices of one axis before writing the output', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'view-axis-'))
  try {
    const args = [
      'tests/fixtures/exr/rgb.exr',
      join(folder, 'red.png'),
      '--at',
      'channel=0',
      '--at',
      'channel=all',
      '--kind',
      'color',
    ]
    await expect(convertCommand(args, new AbortController().signal)).rejects.toThrow(/once per/)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('does not reopen the HTJ2K stream for each wavelet level', async () => {
  const bytes = await readFile('tests/fixtures/htj2k/tiles.jhc')
  let reads = 0
  const source = {
    size: bytes.length,
    async read(offset: number, length: number) {
      if (length === bytes.length) reads++
      return bytes.subarray(offset, offset + length)
    },
  }
  const view = await openView(source, { maxEdge: 64 })
  try {
    expect(view.width).toBe(37)
    // The main reader and the view each need their own forward decoder.
    expect(reads).toBeLessThanOrEqual(2)
  } finally {
    await view.close()
  }
})
