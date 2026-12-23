import { expect, it } from 'vitest'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'

type Paper = Awaited<ReturnType<typeof openPdfPages>>
async function read(input: Uint8Array, options?: Parameters<Paper['draw']>[1]) {
  const paper = await openPdfPages(input)
  const { dataset, width, height, notes } = await paper.draw(1, options)
  paper.close()
  const pixels = new Uint8Array(width * height * 3)
  for await (const band of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
    pixels.set(band.data, band.y * width * 3)
    band.release?.()
  }
  return {
    notes,
    pixels,
    at(x = 50, y = 50) {
      const p = (x + width * y) * 3
      return (Number(pixels[p]) << 16) | (Number(pixels[p + 1]) << 8) | Number(pixels[p + 2])
    },
  }
}
const full = '0 0 100 100 re f'
const red = '<</FunctionType 2/Domain[0 1]/C0[0 0 0]/C1[1 0 0]/N 1>>'
const range = '/Range[0 1 0 1 0 1]'
it('uses floating point Separation and DeviceN inks for paths and leaves None clear', async () => {
  for (const [inks, values, fn] of [
    ['/Separation/R', '.5', red],
    [
      '/Separation/R',
      '.5',
      streamObject(`/FunctionType 0/Domain[0 1]/Size[2]/BitsPerSample 8${range}`, '\0\0\0\xff\0\0'),
    ],
    [
      '/Separation/R',
      '.5',
      `<</FunctionType 3/Domain[0 1]/Functions[${red}]/Bounds[]/Encode[0 1]>>`,
    ],
    ['/DeviceN[/R /G]', '.5 0', streamObject(`/FunctionType 4/Domain[0 1 0 1]${range}`, '{ 0 }')],
  ] as const) {
    const p = await read(
      pageFile(
        '/T cs ' +
          values +
          ' sc 0 0 50 100 re f /T CS ' +
          values +
          ' SCN 10 w 20 50 m 90 50 l S /N cs 1 scn ' +
          full,
        `/ColorSpace<</T[${inks}/DeviceRGB 5 0 R]/N[/Separation/None/DeviceRGB 5 0 R]>>`,
        [fn],
      ),
    )
    expect([p.at(10), p.at(75), p.at(90, 90), p.notes]).toEqual([0x800000, 0x800000, 0xffffff, []])
  }
})
