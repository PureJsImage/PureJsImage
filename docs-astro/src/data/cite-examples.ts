/**
 * The examples of /cite/, also in docs/cite-tool.md. `tests/cite-tool.test.ts` runs all of them except
 * the commands and the prompt.
 */
export const citeNodeExample = `import { writeFile } from 'node:fs/promises'
import { cite, openCitation } from 'purejsimage/cite'

const answer = await cite('fans-1.pdf', { find: '23.4', near: 'fan A high power', maxTokens: 400 })
console.log(answer.found, answer.reason)
console.log(answer.picture.tokens, 'tokens, the whole page', answer.overviewTokens)
const [citation] = answer.citations
await writeFile('cited.png', answer.picture.bytes)
await writeFile('citation.json', JSON.stringify(citation, null, 2))

for (const file of ['fans-1.pdf', 'fans-2.pdf']) {
  const { same, reason } = await openCitation(citation, { file })
  console.log(file, same, reason)
}`

export const citeNodeOutput = `yes "23.4" stands on page 2 in the row "High" under "Power (W)". It is the best fit for "fan A high power" of 2 places.
135 tokens, the whole page 1496
fans-1.pdf yes The file, the words and the pixels are the same.
fans-2.pdf no This is another file. The place says "24.1" there, and the citation says "23.4".`

export const citeShellExample = `npx purejsimage cite fans-1.pdf --find 23.4 --near 'fan A high power' --max-tokens 400 --output citation.png
npx purejsimage cite citation.json fans-2.pdf`

export const citeBrowserExample = `import { openCitation } from 'purejsimage/cite'

document.querySelector('#pdf').onchange = async ({ target }) => {
  const json = document.querySelector('#citation').value
  const { same, reason, picture } = await openCitation(json, { file: target.files[0] })
  document.querySelector('#answer').textContent = \`\${same}: \${reason}\`
  if (!picture) return
  const image = new Blob([picture.bytes], { type: picture.mimeType })
  document.querySelector('#place').src = URL.createObjectURL(image)
}`

export const citeLinkExample = `import { readFile } from 'node:fs/promises'

const citation = JSON.parse(await readFile('citation.json', 'utf8'))
const file = 'https://purejsimage.com/demo-data/app/cite/fans-1.pdf'
console.log(
  \`https://purejsimage.com/cite/#citation=\${encodeURIComponent(JSON.stringify(citation))}\` +
    \`&file=\${encodeURIComponent(file)}\`,
)`

export const citePrompt =
  'Check the installed PureJsImage guide. Find the answer to my question in the PDF I name with cite. Give me the value with its unit, its row and its page. If two places fit, show me both. Save the citation as JSON and give me a link that opens it at purejsimage.com/cite/.'
