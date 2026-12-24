import { openPdfPages } from '../../src/pdf-pages/index.ts'

const plane = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
type Doc = Awaited<ReturnType<typeof openPdfPages>>

/** Draw page 1. `at` gives a pixel as one number, such as 0xff0000 for red. */
export async function drawn(input: Uint8Array | Doc, options?: Parameters<Doc['draw']>[1]) {
  const doc = input instanceof Uint8Array ? await openPdfPages(input) : input
  const { width, height, dataset, notes } = await doc.draw(1, options)
  const data = new Uint8Array(width * height * 3)
  for await (const block of dataset.readPlane(plane)) {
    data.set(block.data, block.y * width * 3)
    block.release?.()
  }
  return {
    data,
    notes,
    width,
    at(x: number, y: number) {
      const p = (y * width + x) * 3
      return (Number(data[p]) << 16) | (Number(data[p + 1]) << 8) | Number(data[p + 2])
    },
  }
}
