/** The examples of /blog/purejsimage-0-30/. `scripts/check-docs-examples.ts` runs them and compares the output. */
export const claimExample = `import { convert, findCopies, openImage } from 'purejsimage'
import { openPdfPages } from 'purejsimage/pdf-pages'

// Read the row for quality 30 on page 2.
const report = await openPdfPages('sample.pdf')
const { lines } = await report.text(2)
report.close()
const rows = lines.map((line) => line.map(([word]) => word))
console.log('Report:', ...rows.find(([quality]) => quality === '30'))

// Find the photo that Figure 1 shows.
const figure = { file: 'sample.pdf', dataset: 0 }
const { places } = await findCopies(['harbor.png', 'galaxy.jpg'], { of: figure })
const photo = places[0].picture.file
console.log('Photo:', photo, places[0].kind)

// Save it at the same quality and measure the change.
const { bytes } = await convert(photo, { format: 'jpeg', quality: 30 })
const { columns } = await openImage(bytes).compare({ with: photo }).table()
const [color] = columns.find(({ name }) => name === 'ciede2000').values
console.log('Test:', bytes.length, 'bytes, color difference', color.toFixed(2))`

export const claimOutput = `Report: 30 15.8 0.38 2.57
Photo: galaxy.jpg resized
Test: 15802 bytes, color difference 2.57`

export const nucleiExample = `import { writeFile } from 'node:fs/promises'
import { openImage } from 'purejsimage'

const nuclei = openImage('nuclei.tif')
  .subtractBackground({ size: 128 }) // even out the light
  .threshold({ above: 'li' }) // mark what is bright
  .fillHoles()
  .split() // separate nuclei that touch
  .objects()
  .keep({ area: { min: 50 } })

const { rowCount, report } = await nuclei.table()
console.log(rowCount)
console.log(report)

const picture = await nuclei.outline().file({ format: 'webp' })
await writeFile('nuclei.webp', picture.bytes)
await writeFile('nuclei.json', JSON.stringify(nuclei))`

export const nucleiOutput = `127
Input 696 x 520 uint16 image. Read at full size.
1 subtractBackground size 128
2 threshold above 177.321 (li): 24.4% marked
3 fillHoles
4 split
5 objects: 141 found. Median 685 px. The largest holds 2.1% of the marked area. 26 touch the edge.
6 keep area from 50: 127 found. Median 703 px. The largest holds 2.2% of the marked area. 20 touch the edge.`
