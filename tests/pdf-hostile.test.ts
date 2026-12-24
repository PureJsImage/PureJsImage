// Small files that ask for much work. All of them are made here.
import { deflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { findCopies, inspect } from '../src/index.ts'
import { extract } from '../src/inspect/node.ts'
import { openPdf } from '../src/readers/pdf.ts'
import { page as jbig2Page, region, segment } from './helpers/jbig2.ts'
import { draw, objects, parts, pdf, streamObject } from './helpers/pdf.ts'

const packed = (dict: string, data: string) =>
  streamObject(
    `${dict}/Filter/FlateDecode`,
    deflateSync(Buffer.from(data, 'latin1')).toString('latin1'),
  )
/** Many pages that share their contents. */
const manyPages = (count: number, contents: string) =>
  objects([
    '<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Count ${count}/Kids[${'4 0 R '.repeat(count)}]>>`,
    contents,
    '<</Type/Page/MediaBox[0 0 2 1]/Contents 3 0 R>>',
  ])
const withForm = (code: string, form: string, resources = '/XObject<</X 5 0 R>>') => {
  const items = parts('', form)
  items[2] = `<</Type/Page/Parent 2 0 R/Contents 4 0 R/Resources<<${resources}>>>>`
  items[3] = packed('', code)
  return objects(items)
}
const seconds = async (task: () => Promise<unknown>) => {
  const start = process.cpuUsage()
  await task()
  const { user, system } = process.cpuUsage(start)
  return (user + system) / 1e6
}

it('ends soon when many pages or forms repeat the same small work', async () => {
  const form = packed('/Subtype/Form', ' ')
  const names = `[${`/${'a'.repeat(1000)}`.repeat(1000)})`
  const files = {
    'the same empty form': withForm('/X Do '.repeat(400_000), form),
    'the same empty mask': withForm(
      '/G gs '.repeat(400_000),
      form,
      '/ExtGState<</G<</SMask<</G 5 0 R>>>>>>',
    ),
    'a damaged list of names': objects([
      '<</Type/Catalog/Pages 2 0 R>>',
      `<</Type/Pages/Count 3000/Kids[${Array.from({ length: 3000 }, (_, i) => `${4 + i} 0 R`).join(' ')}]>>`,
      names,
      ...Array.from({ length: 3000 }, () => '<</MediaBox[0 0 2 1]/Contents 3 0 R>>'),
    ]),
  }
  for (const [name, file] of Object.entries(files)) {
    const time = await seconds(() => inspect(file))
    expect(time, name).toBeLessThan(3)
  }
}, 120_000)

it('stops when the signal is aborted, also between short steps', async () => {
  // One white and one black pixel, 2000 times for each row.
  const row = Buffer.from('23a23a'.repeat(1000), 'hex').toString('latin1')
  const fax = streamObject(
    '/Subtype/Image/Width 4000/Height 3000/BitsPerComponent 1/ColorSpace/DeviceGray' +
      '/DecodeParms[null<</K -1/Columns 4000>>]/Filter[/FlateDecode/CCITTFaxDecode]',
    deflateSync(Buffer.from(row.repeat(3000), 'latin1')).toString('latin1'),
  )
  // Three layers over the whole page, each from an empty arithmetic stream.
  const layer = [...region(4000, 6000), 2, 3, -1, 255, 172]
  const scan = streamObject(
    '/Subtype/Image/Width 4000/Height 6000/BitsPerComponent 1/ColorSpace/DeviceGray/Filter/JBIG2Decode',
    Buffer.from([
      ...jbig2Page(4000, 6000),
      ...[2, 3, 4].flatMap((id) => segment(id, 38, layer)),
    ]).toString('latin1'),
  )
  const long = manyPages(1, packed('', 'n '.repeat(900_000)))
  const area = { dataset: 0, region: { x: 0, y: 0, width: 8, height: 8 } }
  const tasks = [
    (signal: AbortSignal) => inspect(long, { signal }),
    (signal: AbortSignal) => extract(pdf(draw, fax), { ...area, signal }),
    (signal: AbortSignal) => extract(pdf(draw, scan), { ...area, signal }),
  ]
  // All the work takes about three seconds.
  const time = await seconds(async () => {
    for (const task of tasks)
      await expect(task(AbortSignal.timeout(20))).rejects.toMatchObject({ name: 'TimeoutError' })
  })
  expect(time).toBeLessThan(1.5)
}, 60_000)

it('limits the work of JBIG2 pictures in proportion to their page', async () => {
  const layer = [...region(4000, 6000), 0, -1, -1, -1, -1, 0, 255, 172]
  const picture = streamObject(
    '/Subtype/Image/Width 1/Height 1/BitsPerComponent 1/ColorSpace/DeviceGray/Filter/JBIG2Decode',
    Buffer.from([...jbig2Page(1, 1), ...segment(2, 42, layer)]).toString('latin1'),
  )
  const file = await openPdf(pdf(draw, picture))
  const read = async () => {
    const plane = { displayAxes: ['x', 'y'] as const, fixedIndices: [] }
    for await (const block of (await file.select({ dataset: 0 })).readPlane(plane)) return block
    return undefined
  }
  await expect(read()).rejects.toThrow(/JBIG2 exceeds the size or work limit/)
})

it('bounds the memory of values that stay in the cache', async () => {
  const items = parts()
  // Each empty string takes two bytes in the file and more than a hundred in memory.
  items[2] = '<</Type/Page/Parent 2 0 R/Contents 4 0 R/Resources 7 0 R>>'
  items.push('null', `<</A[${`[${'()'.repeat(99_000)}]`.repeat(6)}]>>`)
  const report = await inspect(objects(items))
  expect(report.status).toBe('limit-exceeded')
})

it('refuses a mask whose shape needs far more reads than it has pixels', async () => {
  const picture = (width: number, height: number, extra = '') =>
    packed(
      `/Subtype/Image/Width ${width}/Height ${height}/BitsPerComponent 8/ColorSpace/DeviceGray${extra}`,
      '\0'.repeat(width * height),
    )
  const file = pdf(draw, picture(16, 20_000, '/SMask 6 0 R'), '', [picture(20_000, 16)])
  await expect(
    extract(file, { dataset: 0, region: { x: 0, y: 0, width: 8, height: 8 } }),
  ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})

it('decodes a picture once when several figures show it', async () => {
  // Uncompressed and Flate pictures are read by rows. The others are decoded as a whole.
  const scan = streamObject(
    '/Subtype/Image/Width 2/Height 1/BitsPerComponent 1/ColorSpace/DeviceGray/Filter/JBIG2Decode',
    Buffer.from(jbig2Page(2, 1)).toString('latin1'),
  )
  const file = await openPdf(pdf(`${draw} ${draw}`, scan))
  const plane = { displayAxes: ['x', 'y'] as const, fixedIndices: [] }
  const buffers = []
  for (const dataset of [0, 1])
    for await (const { data } of (await file.select({ dataset })).readPlane(plane))
      buffers.push(data.buffer)
  expect(buffers).toHaveLength(2)
  expect(buffers[0]).toBe(buffers[1])
})

it('reads a picture once in findCopies when many figures show it', async () => {
  const picture = packed(
    '/Subtype/Image/Width 3000/Height 3000/BitsPerComponent 8/ColorSpace/DeviceGray',
    '\0\xff\x80'.repeat(3_000_000),
  )
  const figure = 'q 1 0 0 1 0 0 cm /X Do Q '
  const name = 'logo.pdf'
  const input = new File([Uint8Array.from(pdf(figure.repeat(60), picture))], name)
  let report: Awaited<ReturnType<typeof findCopies>> | undefined
  // One picture takes about a third of a second.
  expect(
    await seconds(async () => {
      report = await findCopies([input])
    }),
  ).toBeLessThan(6)
  expect(report?.groups).toHaveLength(1)
  expect(report?.groups[0]?.names).toHaveLength(60)
}, 60_000)
