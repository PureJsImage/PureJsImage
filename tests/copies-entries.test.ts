import { expect, it } from 'vitest'
import { findCopies as inBrowser } from '../src/browser.ts'
import { encodeTiffDocument } from '../src/codecs/tiff.ts'
import { findCopies } from '../src/index.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { gray, pdf } from './helpers/pdf.ts'
import { makeDng } from './support/dng.ts'
import { makePsd } from './support/make-psd.ts'

it('finds both instances of a figure inside a scanned PDF', async () => {
  const name = 'paper.pdf'
  const input = pdf('q 1 0 0 1 0 0 cm /X Do Q q 1 0 0 1 1 0 cm /Y Do Q', gray('xy'), '', [
    gray('xy'),
  ])
  const files = [{ name, input }]
  const report = await findCopies(files)
  expect(report.failed).toEqual([])
  expect(report.groups[0]?.pictures).toEqual([
    { file: name, dataset: 0 },
    { file: name, dataset: 1 },
  ])
  expect(report.files.map((e) => e.picture)).toContainEqual({ file: name, page: 1 })
  const result = await findCopies(files, { of: { file: input, dataset: 0 } })
  expect(result.places.map((p) => p.picture)).toEqual(report.groups[0]?.pictures)
  expect(result.places[0]).toMatchObject({
    box: { x: 0, y: 0, width: 2, height: 1 },
    share: 1,
    kind: 'identical',
  })
  const limited = await findCopies(files, { maxEntriesPerFile: 1 })
  expect(limited.notes[0]).toContain('maxEntriesPerFile')
  expect(limited.files).toHaveLength(1)
  await expect(findCopies(files, { maxEntriesPerFile: 0 })).rejects.toThrow('maxEntriesPerFile')
})

it('uses the displayed DNG and lists PSD layers as datasets', async () => {
  const planes = [0, 1, 2].map(() => new Uint8Array(12))
  const layer = {
    name: 'content',
    width: 4,
    height: 3,
    channels: [0, 1, 2].map((i) => [i, new Uint8Array(12).fill(23)] as const),
  }
  const input = makePsd({ width: 4, height: 3, planes, layers: [layer, layer] })
  const result = await findCopies([
    { name: 'layers.psd', input },
    { name: 'a.dng', input: makeDng() },
  ])
  expect(result.failed).toEqual([])
  expect(result.files[0]).toMatchObject({ format: 'dng', width: 8, height: 6 })
  expect(result.groups[0]?.pictures).toEqual([
    { file: 'layers.psd', dataset: 1 },
    { file: 'layers.psd', dataset: 2 },
  ])
})

it('selects TIFF pages by frame and reuses a browser File', async () => {
  const tiff = new Uint8ArraySink()
  await encodeTiffDocument(tiff, {
    runtime: nodeRuntime,
    options: { format: 'classic' },
    pages: [0, 1].map((i) => ({
      width: 4,
      height: 3,
      pixelFormat: 'rgb8',
      blocks: {
        async *[Symbol.asyncIterator]() {
          yield {
            x: 0,
            y: 0,
            width: 4,
            height: 3,
            stride: 12,
            format: 'rgb8' as const,
            data: new Uint8Array(36).fill(i),
          }
        },
      },
    })),
  })
  const input = new File([tiff.toUint8Array().slice()], 'stack.tif')
  const saved = await inBrowser([input])
  expect(saved.files.map((f) => f.picture.frame)).toEqual([0, 1])
  expect(saved.groups).toEqual([])
  const index = new File([saved.index.slice()], 'copies')
  const result = await inBrowser([input], { index, of: { file: input, frame: 1 } })
  expect(result.reused).toBe(1)
  expect(result.places).toMatchObject([{ picture: { file: 'stack.tif', frame: 1 }, same: 1 }])
})
