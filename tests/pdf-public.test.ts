import { expect, it } from 'vitest'
import { convert, locate, openImage, openView } from '../src/index.ts'
import { openPdfPages } from '../src/pdf-pages/node.ts'
import { pageFile } from './helpers/pdf-page.ts'

const file = pageFile(
  '1 0 0 rg 0 0 20 20 re f BT /F 10 Tf 10 80 Td (Figure 3) Tj ET',
  '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>',
)
async function drawing(width = 100) {
  const paper = await openPdfPages(file)
  try {
    return await paper.draw(1, { width })
  } finally {
    paper.close()
  }
}

it('reads a drawn region, releases it and enforces the read budget', async () => {
  const page = await drawing(3000)
  let released = 0
  const dataset = {
    descriptor: page.dataset.descriptor,
    async *readPlane(request: Parameters<typeof page.dataset.readPlane>[0]) {
      expect(request.width).toBeLessThan(3000)
      for await (const block of page.dataset.readPlane(request))
        yield {
          ...block,
          release() {
            released++
            block.release?.()
          },
        }
    },
  }
  const region = { x: 10, y: 2900, width: 2, height: 1 }
  const image = openImage({ ...page, dataset }).region(region)
  const pixels = await image.pixels()
  expect([...pixels.data]).toEqual([255, 0, 0, 255, 0, 0])
  expect(released).toBeGreaterThan(0)
  await expect(
    openImage(page, { limits: { maxExecutionBytes: 1 } })
      .region(region)
      .pixels(),
  ).rejects.toThrow(/execution/)
  await expect(openImage(page, { limits: { maxPixels: 1 } }).pixels()).rejects.toThrow(/maxPixels/)
  await expect(openView({ ...page, width: 3 })).rejects.toThrow(/dimensions/)
  await expect(convert(page, { format: 'png' }, { signal: AbortSignal.abort() })).rejects.toThrow()
})

it('keeps drawing notes through conversion, look, compare, locate and view', async () => {
  const page = await drawing()
  const { bytes, report, program } = await convert(page, { format: 'png' })
  expect(report).toContain('Courier')
  expect(JSON.stringify(program)).not.toContain('descriptor')
  const comparison = await openImage(bytes).compare({ with: page }).table()
  expect(comparison.row(0).different).toBe(0)
  expect(comparison.report).toContain('Courier')
  expect((await openImage(page).look()).report).toContain('Courier')
  expect((await locate(bytes, { in: page })).notes?.join()).toContain('Courier')
  const view = await openView(page)
  try {
    expect(view.notes.join()).toContain('Courier')
  } finally {
    await view.close()
  }
  expect((await openImage(page).pixels()).width).toBe(100)
})
