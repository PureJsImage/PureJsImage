# Check a citation

## Quick Answer

To check a number in a PDF, open the file on [Check a citation](https://purejsimage.com/cite/) and type
the number, or the names of its row and heading. The page shows where it stands.

You can also open a citation, a small JSON text that says where an answer was read: the file, the page
and the boxes around the value, its row and its headings. The page then tells you whether that place
still says the same. The files stay on your computer.

In code, use `cite` and `openCitation` from `purejsimage/cite`. This needs version 0.31.0 or newer.

## Check an answer

Choose the document and paste the citation, or drop both files on the page. The four samples show a
citation that fits, one that does not, a number that stands in two rows, and a question by row and
heading.

| Answer | What was found |
| --- | --- |
| The same | The file is the one of the citation, and the place shows what it showed then. |
| Not sure | You have to look. The file can be another one with the same words at the same place. |
| Different | The place says something else in this file, or the file has no such place. |

Below the answer are the picture for a model, the whole page with a box around each cited part, and
the stored words of each part. Click a box or a line of the list to see the part larger.

The check compares the place with the citation. It does not know whether the answer is right. Read the
value, its row and its headings in the picture yourself, and read the notes.

## Make a citation

- Type the value in **Find**. Type words of its row, heading or title in **Near** when the value stands
  in several places. The page lists the places, and you choose one.
- When you do not know the value, choose **By row and heading**. Type the names as the table has them,
  such as `High` and `Power (W)`. The page answers with the value, such as "Found: 23.4 W". One name is
  enough when the table has no other.
- "Not sure" means that several cells fit. Choose one, or type words of the table title or the group in
  **Near**. "Found, with a note" means that something needs a look, such as a row with a longer name.
- **Cite a part** lets you drag over a part of the page. This also works for scans, photos and charts.
  **Cite a part with numbers** does the same from the keyboard.
- The slider sets how many tokens the picture may use. The bars compare it with the whole page.
- Copy or save the JSON, save the picture, or copy a link.

A scan has no stored words unless someone added a text layer. A search finds nothing there. In code and in a
shell, a program can
[read the scan](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scans.md). The citation opens here, but the page does not read its words
again. A PDF that needs a password does not open here.

## Run it in Node.js

This needs Node.js 22 or newer. Save both revisions of the sample report,
[fans-1.pdf](https://purejsimage.com/demo-data/app/cite/fans-1.pdf) and
[fans-2.pdf](https://purejsimage.com/demo-data/app/cite/fans-2.pdf). Save this as `cite.mjs` and run
`node cite.mjs`.

```js
import { writeFile } from 'node:fs/promises'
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
}
```

It writes `cited.png` and `citation.json` and prints:

```text
yes "23.4" stands on page 2 in the row "High" under "Power (W)". It is the best fit for "fan A high power" of 2 places.
135 tokens, the whole page 1496
fans-1.pdf yes The file, the words and the pixels are the same.
fans-2.pdf no This is another file. The place says "24.1" there, and the citation says "23.4".
```

The number 23.4 stands in two rows of the report. Without `near`, `found` is `unclear` and `citations`
holds both places. Show them to the person who asked. Do not pick one.

With version 0.32.0 or newer, `cite` also takes the names: `{ row: 'High', heading: 'Power (W)', near: 'Fan A' }`.

In a terminal:

```sh
npx purejsimage cite fans-1.pdf --find 23.4 --near 'fan A high power' --max-tokens 400 --output fan-a.png
npx purejsimage cite fan-a.json fans-2.pdf
```

## Check a citation in your own page

The HTML needs `<input type="file" id="pdf">`, `<textarea id="citation">`, `<p id="answer">` and
`<img id="place">`. Bundle the script with Vite, esbuild or webpack.

```js
import { openCitation } from 'purejsimage/cite'

document.querySelector('#pdf').onchange = async ({ target }) => {
  const json = document.querySelector('#citation').value
  const { same, reason, picture } = await openCitation(json, { file: target.files[0] })
  document.querySelector('#answer').textContent = `${same}: ${reason}`
  if (!picture) return
  const image = new Blob([picture.bytes], { type: picture.mimeType })
  document.querySelector('#place').src = URL.createObjectURL(image)
}
```

## Link to the page

This prints a link that opens the citation. The part after `#` stays in the browser, so no server gets
the citation.

```js
import { readFile } from 'node:fs/promises'

const citation = JSON.parse(await readFile('citation.json', 'utf8'))
const file = 'https://purejsimage.com/demo-data/app/cite/fans-1.pdf'
console.log(
  `https://purejsimage.com/cite/#citation=${encodeURIComponent(JSON.stringify(citation))}` +
    `&file=${encodeURIComponent(file)}`,
)
```

| Part | What it holds |
| --- | --- |
| `#citation=` | The JSON of one citation, a list of them, or a whole answer of `cite`, with `encodeURIComponent` |
| `#v1=` | The same in a shorter form. **Copy link** writes it. |
| `&file=` | Optional. The public https address of the document |

The link does not hold the document. The page names the file it needs, with its size and SHA-256. With
`&file=`, it asks the reader first and then loads the file. The server of the file must allow other
sites to read it (CORS). A link can have up to 32,768 characters.

## Use with a coding agent

```text
Check the installed PureJsImage guide. Find the answer to my question in the PDF I name with cite. Give me the value with its unit, its row and its page. If two places fit, show me both. Save the citation as JSON and give me a link that opens it at purejsimage.com/cite/.
```
