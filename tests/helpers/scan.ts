import { deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { convert } from '../../src/convert/index.ts'
import { openPdfPages } from '../../src/pdf-pages/index.ts'
import type { PageToRead, PageWords, ReadWord } from '../../src/pdf-pages/page-reader.ts'
import { streamObject } from './pdf.ts'
import { pageFile } from './pdf-page.ts'

/**
 * The first page of a file as a scan: one gray picture without words. `hidden` are operators for
 * the invisible words that some programs add. `turn` is how the sheet lies in the scanner, clockwise.
 */
export async function scanOf(file: Uint8Array, hidden = '', turn: 0 | 90 | 180 | 270 = 0) {
  const paper = await openPdfPages(file)
  const [flat = { width: 1, height: 1 }] = paper.pages
  const size = turn % 180 ? { width: flat.height, height: flat.width } : flat
  const width = Math.round((flat.width * 150) / 72)
  const { bytes } = await convert(await paper.draw(1, { width }), { format: 'png' })
  paper.close()
  const { data, info } = await sharp(bytes)
    .rotate(turn)
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return pageFile(
    `q ${size.width} 0 0 ${size.height} 0 0 cm /X Do Q ${hidden && `BT 3 Tr ${hidden} ET`}`,
    '/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>>>/XObject<</X 5 0 R>>',
    [
      streamObject(
        `/Type/XObject/Subtype/Image/Width ${info.width}/Height ${info.height}/BitsPerComponent 8/ColorSpace/DeviceGray/Filter/FlateDecode`,
        deflateSync(data).toString('latin1'),
      ),
    ],
    '',
    '',
    `${size.width} ${size.height}`,
  )
}

/** A made-up reader. It knows the words from the file that the scan was made from. */
export const readerOf =
  (file: Uint8Array, change: (word: ReadWord) => ReadWord = (word) => word) =>
  async ({ width }: PageToRead): Promise<PageWords> => {
    const paper = await openPdfPages(file)
    const { lines } = await paper.text(1, { width })
    paper.close()
    const words = lines.flat().map(([text, x, y, w, h]) => {
      // Programs give the box around the ink, and stored words have the height of the font.
      const ink = { x: x + 0.05 * h, y: y + 0.12 * h, width: w - 0.1 * h, height: 0.76 * h }
      const word = { text, ...ink, confidence: 0.95 }
      return change(word)
    })
    return { by: 'reader 1.0', words }
  }
