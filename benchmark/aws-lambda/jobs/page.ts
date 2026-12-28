import { convert } from 'purejsimage/convert'
import { openPdfPages } from 'purejsimage/pdf-pages'

export async function run(file: Uint8Array) {
  const pdf = await openPdfPages(file)
  try {
    const page = await pdf.draw(1, { width: 800 })
    const { bytes } = await convert(page, { format: 'png' })
    return { answer: page.notes, pictures: [bytes] }
  } finally {
    pdf.close()
  }
}
