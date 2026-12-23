import { expect, it } from 'vitest'
import { ImageError } from '../src/errors.ts'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { axial, fields, form, full, grid, meshFile, shade, tiled } from './helpers/pdf-paint.ts'

async function draw(data: Uint8Array, width = 8) {
  const doc = await openPdfPages(data)
  const { dataset } = await doc.draw(1, {
    width,
    limits: { maxWorkingBytes: 1 << 20, maxPixels: width === 8 ? 64 : 35000000 },
  })
  doc.close()
  let pixels = 0
  for await (const band of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
    pixels += band.width * band.height
    band.release?.()
  }
  if (!pixels) throw Error('Empty page')
}
const group = '/Group<</S/Transparency/I true/CS/DeviceGray>>'
const paint = `/Pattern cs /P scn ${full}`
const mask = '/ExtGState<</M<</SMask<</S/Alpha/G 5 0 R>>>>>>'
it('bounds repeated forms, recursion, nested bands, tiny steps and malformed meshes', async () => {
  const nested = Array.from({ length: 50 }, (_, i) =>
    streamObject(
      `/Subtype/Form/BBox[0 0 5000 7000]${group}/Resources<</XObject<</X ${6 + i} 0 R>>>>`,
      i === 49 ? '0 0 5000 7000 re f' : '/X Do',
    ),
  )
  const tests = [
    pageFile('/X Do '.repeat(10000), '/XObject<</X 5 0 R>>/Pattern<</P 6 0 R/Q 7 0 R>>', [
      streamObject(form, paint),
      streamObject(grid, `/Pattern cs /Q scn ${full}`),
      streamObject(grid, full),
    ]),
    pageFile('/X Do', '/XObject<</X 5 0 R>>', nested, '', '', '5000 7000'),
    shade(
      streamObject(
        '/ShadingType 6/ColorSpace/DeviceGray/BitsPerCoordinate 1/BitsPerComponent 1/BitsPerFlag 2/Decode[0 1 0 1 0 1]',
        '\0'.repeat(4000000),
      ),
    ),
    pageFile(`/M gs ${full}`, mask, [streamObject(form + group, `/M gs ${full}`)]),
    tiled(`${grid}/Resources<</Pattern<</P 5 0 R>>>>`, paint),
    tiled(grid.replace('XStep 20', 'XStep 0'), full),
    tiled(grid.replace('YStep 20', 'YStep .00000001'), full),
    tiled(`${grid}/Matrix[1 1 1 1 0 0]`, full),
    meshFile(4, [2, 0, 0, 0]),
    meshFile(5, [1, 2, 3, 4, 5, 6]),
    meshFile(7, [1, ...Array<number>(36).fill(0)]),
    shade(streamObject(`/ShadingType 6${fields}/BitsPerFlag 3`, 'abcd')),
    shade('<</ShadingType 2/Coords[0 0 10 0]/ColorSpace/DeviceGray/Function 6 0 R>>', [
      '<</FunctionType 3/Domain[0 1]/Bounds[]/Encode[0 1]/Functions[6 0 R]>>',
    ]),
  ]
  for (const [i, pdf] of tests.entries())
    await expect(draw(pdf, i === 1 ? 5000 : 8), String(i)).rejects.toBeInstanceOf(ImageError)
}, 2500)

it('bounds 2000 damaged content streams and 500 damaged meshes', async () => {
  const inputs = [
    `q /A gs ${paint} Q`,
    `/M gs /S sh`,
    `/A gs 0 0 10 10 re W n /X Do`,
    `/Pattern CS /P SCN 5 w 2 2 m 70 70 l S`,
  ]
  const res = `${mask.replace('/M<<', '/A<</BM/SoftLight/ca .6>>/M<<')}/Pattern<</P 6 0 R>>/Shading<</S<<${axial}>>>>/XObject<</X 5 0 R>>`
  const extra = [streamObject(form + group, '0 0 50 50 re f'), streamObject(grid, full)]
  let seed = 63855
  function rand() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed >>> 8
  }
  let passes = 0
  for (let i = 0; i < 2500; i++) {
    const mesh = i >= 2000
    const data = mesh
      ? Array<number>(37).fill(0)
      : Array.from(inputs[i % 4] ?? '', (ch) => ch.charCodeAt(0))
    const changes = 1 + (rand() % 5)
    for (let j = 0; j < changes; j++) {
      const pos = rand() % data.length
      data[pos] = Number(data[pos]) ^ (1 + (rand() % 255))
    }
    try {
      await draw(
        mesh
          ? meshFile(4 + (i % 4), data.slice(0, rand() % 38))
          : pageFile(String.fromCharCode(...data), res, extra),
      )
      passes++
    } catch (e) {
      if (!(e instanceof ImageError)) throw e
    }
  }
  expect(passes).toBeGreaterThan(0)
  expect(passes).toBeLessThan(2500)
}, 2500)
