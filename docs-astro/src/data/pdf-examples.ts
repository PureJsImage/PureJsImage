/**
 * The examples of /pdf/, also in docs/pdf-tool.md. `scripts/check-docs-examples.ts` runs those for Node.js
 * and the terminal, and `browser-tests/pdf-tool.pw.ts` the one for browsers.
 */
export const pdfNodeExample = `import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage'
import { openPdfPages } from 'purejsimage/pdf-pages'

const paper = await openPdfPages('sample.pdf', { fonts: 'system' })
try {
  for (const { page } of paper.pages) {
    const picture = await paper.draw(page, { width: 1600 })
    const { bytes } = await convert(picture, { format: 'png' })
    await writeFile(\`page-\${page}.png\`, bytes)

    const { lines, notes } = await paper.text(page, { width: 1600 })
    for (const [word, x, y, width, height] of lines.flat())
      if (word === 'CIEDE2000') console.log({ page, word, x, y, width, height })
    console.log(picture.notes, notes) // what was skipped or replaced
  }
} finally {
  paper.close()
}`

export const pdfNodeOutput = `{ page: 1, word: 'CIEDE2000', x: 829, y: 1467, width: 144, height: 33 }
[] []
{ page: 2, word: 'CIEDE2000', x: 1293, y: 289, width: 127, height: 30 }
[] []`

// The boxes of the first line fit the picture of the second only if both have the same width.
export const pdfShellExample = `npx purejsimage text sample.pdf --page 2 --json
npx purejsimage convert sample.pdf page-2-952.png --page 2 --width 952`

export const pdfBrowserExample = `import { convert } from 'purejsimage/browser'
import { openPdfPages } from 'purejsimage/pdf-pages'

document.querySelector('#pdf').onchange = async ({ target }) => {
  const paper = await openPdfPages(target.files[0])
  const page = await paper.draw(1, { width: 1200 })
  const { bytes } = await convert(page, { format: 'png' })
  const { lines } = await paper.text(1, { width: 1200 })
  paper.close()

  const png = new Blob([bytes], { type: 'image/png' })
  document.querySelector('#page').src = URL.createObjectURL(png)
  document.querySelector('#text').textContent =
    lines.map((line) => line.map(([word]) => word).join(' ')).join('\\n')
}`
