/**
 * The example on the homepage. `scripts/check-docs-examples.ts` runs it and compares the output.
 * `notes` also says when a file was cut short or a candidate was not checked.
 */
export const homeExample = `import { writeFile } from 'node:fs/promises'
import { findCopies, openView } from 'purejsimage'

const files = ['galaxy.jpg', 'paper.pdf'] // or the name of a folder
const { places, ...search } = await findCopies(files, { of: 'crop.jpg' })
const problems = [...search.failed, ...search.notes]
if (problems.length) console.warn('Check these:', problems)
for (const [i, { picture, box }] of places.entries()) {
  console.log(picture, box)
  const view = await openView(picture)
  try {
    const { bytes, mimeType } = await view.zoom(box)
    await writeFile(\`place-\${i}.\${mimeType.slice(6)}\`, bytes)
  } finally {
    await view.close()
  }
}`

export const homeExampleOutput = `{ file: 'galaxy.jpg' } { x: 148, y: 90, width: 369, height: 275 }
{ file: 'paper.pdf', dataset: 0 } { x: 74, y: 45, width: 185, height: 138 }`
