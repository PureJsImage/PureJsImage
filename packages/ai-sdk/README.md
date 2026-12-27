<p align="center">
  <a href="https://purejsimage.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://purejsimage.com/assets/brand/purejsimage-accent-for-dark-512.png">
      <img src="https://purejsimage.com/assets/brand/purejsimage-accent-for-light-512.png" width="280" alt="PureJsImage">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://purejsimage.com/">Website</a> ·
  <a href="https://purejsimage.com/integrations/ai-sdk/"><strong>Package guide</strong></a> ·
  <a href="https://purejsimage.com/docs/">Docs</a> ·
  <a href="https://github.com/PureJsImage/PureJsImage/tree/main/packages/ai-sdk">Source</a>
</p>

# Show images and PDF pages to a model with the AI SDK

`@purejsimage/ai-sdk` gives a model in the [Vercel AI SDK](https://ai-sdk.dev) a tool, `purejsimage_look`, that shows pictures from PDF, TIFF, PSD, DICOM, GeoTIFF, FITS, microscopy and [other files](https://purejsimage.com/scientific-formats/), and zooms into large photos.

## Installation

```sh
npm install ai @purejsimage/ai-sdk
```

Use AI SDK 7 and Node.js 22 or later. The tool also runs in browsers and edge functions. It needs no
native programs.

## Usage

Give the model a folder, and ask about a file in it:

```js
import { anthropic } from '@ai-sdk/anthropic'
import { imageTools } from '@purejsimage/ai-sdk/node'
import { generateText, isStepCount } from 'ai'

const { text } = await generateText({
  model: anthropic('claude-sonnet-5'),
  tools: imageTools({ folder: './reports' }),
  stopWhen: isStepCount(8),
  prompt: 'What is the output power in report.pdf? Name the page.',
})
console.log(text)
```

The model calls the tool with `{ "path": "report.pdf", "find": "output power" }`. It gets a picture of the
place and this text:

```text
report.pdf: PDF, 2 pages. "output power" was found once. All 2 pages were searched.
Page 2, zoom [0, 0, 952, 283]: "Measured output power 23.41 dBm"
The picture shows this part of page 2. The words are at [200, 166, 108, 18] in pixels of the page. A column heading can be higher up on the page.
```

`stopWhen` matters. Without it the SDK stops after the first tool call, before the model can answer.
`streamText` takes the same tools.

### Files in memory

For uploads, browsers and edge functions, import from `@purejsimage/ai-sdk`. This entry uses no Node.js
modules. Pass files by name as a `File`, a `Blob` or bytes. Write the names in the prompt, because the
model cannot list them.

```js
import { imageTools } from '@purejsimage/ai-sdk'

const tools = imageTools({ files: { [upload.name]: upload } })
```

Many PDF files leave out common fonts such as Helvetica. This entry then draws the letters with a plain
font, and the answer says so. The folder entry uses the fonts of the computer.

`files` can also be a function, such as one that reads from your storage. Return `undefined` when the
person may not open the file. The model does not see the message of an error that the function throws, so
log it there.

```js
const tools = imageTools({
  files: async (name, signal) => {
    const response = await fetch(storageUrl(user, name), { signal })
    return response.ok ? response.blob() : undefined
  },
})
```

In a browser the tool adds 10 kB of gzipped JavaScript to the first load. The rest loads with the first call
and depends on the file: 259 kB in all for a JPEG, and 331 kB for a page of a PDF.

### Try it without an account

The [reference app](https://github.com/PureJsImage/PureJsImage/tree/main/packages/ai-sdk/examples) answers a question about a PDF and shows the place it comes from. It starts with
a stand-in for a model that only looks for the words in quotes.

```sh
git clone https://github.com/PureJsImage/PureJsImage.git
cd PureJsImage
npm ci
npm run build -w @purejsimage/ai-sdk
npm run example -w @purejsimage/ai-sdk
```

## Choose a provider that takes pictures from tools

The picture goes back to the model as a `file` part of the tool result. We looked at the requests that
these providers make from it:

| Provider | Picture in a tool result |
| --- | --- |
| `@ai-sdk/anthropic` 4.0.128 | Sent as an image |
| `@ai-sdk/openai` 4.0.144, `openai()` | Sent as an image |
| `@ai-sdk/google` 4.0.149 | Sent as an image |
| `@ai-sdk/openai` 4.0.144, `openai.chat()` | **Sent as text.** The model sees no picture, and you pay for the Base64 text |
| `@ai-sdk/openai-compatible` 3.0.112 | **Sent as text**, the same way |

For the last two, and for a model without vision, set `pictures: false`. The model then gets the text of
the answer, which includes the lines that `find` found.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `folder` | | One folder or a list. A relative path is looked up in each one. Only from `@purejsimage/ai-sdk/node` |
| `files` | | Files by name, or a function. Only from `@purejsimage/ai-sdk` |
| `maxEdge` | 1568 | Longest side of a picture in pixels |
| `maxTokens` | 1568 | Most tokens of a picture, at one token for 28 x 28 pixels |
| `timeLimit` | 30000 | Milliseconds for one call |
| `limits` | [defaults](https://github.com/PureJsImage/PureJsImage/blob/main/docs/inspect.md) | Bytes and pixels that one call may read. When you set `maxPixels` or `maxDecodedBytes`, a larger image is refused, also for a zoom |
| `pictures` | `true` | `false` returns text only |
| `keepOpen` | 0 | Milliseconds to keep the last image open. A zoom is then quicker, and the memory stays in use |

For scanned PDFs, pass `words: readScan` to `imageTools` with either `files` or `folder`.
Only your app chooses the [reader](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scans.md)
that `find` uses. Add `hiddenWords: 'replace'` to read pages with invisible text again.
These options need a version of PureJsImage after 0.31.0.

`abortSignal` of `generateText` and `streamText` stops a call. With AI SDK 7.0.0 the tool stops too, but
`generateText` then returns and does not throw. 7.1.20 throws.

## What the model gets

| Field | Meaning |
| --- | --- |
| `path` | The file. The only field that is required |
| `page` | A page of a PDF, from 1 |
| `find` | Words or a number in a PDF. One match gives a picture of the place. Several matches give a list with pages and places |
| `dataset` | One image of several, such as a figure of a PDF or a layer of a PSD |
| `plane` | A position in a stack, such as `z=3,channel=0` |
| `zoom` | A part to show larger, as `[x, y, width, height]` in pixels of the file |
| `range` | The values to draw as black and white, such as `[0, 4095]` |

The description costs about 310 tokens in each request (1,238 bytes with Anthropic). An answer has less than 4 kB of text and one
picture. When a file holds several planes, the answer shows them on one sheet and tells the model to ask
the person. When something is wrong, the answer says what to do next.

Your app gets the same answer in `toolResults` as plain JSON, so you can show the picture next to the
text: `{ text, picture: { mediaType, data, width, height, tokens } }`. `data` is Base64. A stored chat
grows by the size of its pictures, often 100 to 500 kB each.

## Safety

- The folder tool opens files below the folder only. A link that leads out of it does not open.
- The folder must not be writable for people that you do not trust. They could swap a link while a file opens.
- A file can contain text that tries to give orders to the model. The tool passes on what is in the
  file. Give the model no other tools that could do harm with it.
- Calls of one `imageTools()` run one after the other. Make one for each request, so that people do not wait
  for each other.

## Compatibility

| Package | Versions |
| --- | --- |
| AI SDK | 7.0.0 and 7.1.20 were tested |
| PureJsImage | 0.30.0 or newer, below 1.0 |
| Node.js | 22 or later |

The tests use the mock model of the SDK. We have not measured how much better a real model answers with
this tool.

For the Pi coding agent, see [@purejsimage/pi](https://purejsimage.com/integrations/pi/).
