import { pngCodec } from 'purejsimage/codecs/png'
import { openPdfPages } from 'purejsimage/pdf-pages'
import { createConvert } from 'purejsimage/tools'

export { createConvert, openPdfPages, pngCodec }

export async function run(file: Uint8Array) {
  const pdf = await openPdfPages(file, { limits: { maxWorkingBytes: 32_000_000 } })
  try {
    const page = await pdf.draw(1, { width: 800 })
    const { bytes } = await createConvert({ codecs: [pngCodec] })(page, { format: 'png' })
    return { answer: page.notes, pictures: [bytes] }
  } finally {
    pdf.close()
  }
}
