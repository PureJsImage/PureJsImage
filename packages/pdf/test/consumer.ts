import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openPdf, type PdfPlace, type Picture, pdfToImages } from '@purejsimage/pdf'

/** A PDF of one page with one line of text. */
function pdfOf(line: string) {
  const text = `BT /F1 18 Tf 72 700 Td (${line}) Tj ET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [4 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
  ]
  let file = '%PDF-1.4\n'
  let table = `xref\n0 6\n0000000000 65535 f \n`
  for (const [i, object] of objects.entries()) {
    table += `${String(file.length).padStart(10, '0')} 00000 n \n`
    file += `${i + 1} 0 obj\n${object}\nendobj\n`
  }
  const end = `trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF\n`
  return new TextEncoder().encode(file + table + end)
}

test('a page becomes a PNG, and a word becomes a crop', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'purejsimage-pdf-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const path = join(folder, 'report.pdf')
  await writeFile(path, pdfOf('Measured output power 23.41 dBm'))

  const images: Picture[] = []
  for await (const image of pdfToImages(path, { width: 1200 })) images.push(image)
  assert.deepEqual(
    images.map(({ width, height, mimeType }) => [width, height, mimeType]),
    [[1200, 1553, 'image/png']],
  )
  assert.match(String(images[0]?.notes[0]), /^Font Helvetica replaced/)
  // As in the browser example of the README. TypeScript takes no other bytes for a Blob.
  const parts: Blob[] = images.map(({ bytes, mimeType }) => new Blob([bytes], { type: mimeType }))
  assert.equal(parts[0]?.size, images[0]?.bytes.length)

  const pdf = await openPdf(path)
  t.after(() => pdf.close())
  const { places } = await pdf.find('23.41', { width: 1200 })
  const place: PdfPlace | undefined = places[0]
  assert(place && places.length === 1)
  assert.equal(place.line, 'Measured output power 23.41 dBm')
  const number = await pdf.toImage(place.page, { width: 1200, region: place.box, format: 'jpeg' })
  assert.deepEqual([number.width, number.height], [place.box.width, place.box.height])
  await assert.rejects(pdf.toImage(2), /This PDF has no page 2/)
})
