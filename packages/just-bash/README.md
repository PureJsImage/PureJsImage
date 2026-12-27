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
  <a href="https://purejsimage.com/integrations/just-bash/"><strong>Package guide</strong></a> ·
  <a href="https://purejsimage.com/docs/">Docs</a> ·
  <a href="https://github.com/PureJsImage/PureJsImage/tree/main/packages/just-bash">Source</a>
</p>

# Images and PDF pages in just-bash

`@purejsimage/just-bash` adds the command `purejsimage` to [just-bash](https://github.com/vercel-labs/just-bash), the shell in TypeScript that agents use as a sandbox. With it an agent can inspect, view, crop, resize and convert images, and draw or read PDF pages. ImageMagick, `pdftoppm` and `pdftotext` cannot run in that shell.

## Installation

```sh
npm install just-bash @purejsimage/just-bash
```

Use just-bash 3.6.5 or a later 3.x, and Node.js 22 or later. It also works with `just-bash/browser`.
That entry imports `node:zlib` for `gzip`. Vite builds it as it is, and esbuild needs `--alias:node:zlib=./empty.cjs`, a file with
`module.exports = {}`.

## Usage

```js
import { purejsimage } from '@purejsimage/just-bash'
import { Bash, OverlayFs } from 'just-bash'

const fs = new OverlayFs({ root: './photos', maxFileReadSize: 256 * 2 ** 20 })
const bash = new Bash({ fs, cwd: fs.getMountPoint(), customCommands: [purejsimage()] })

const { stdout } = await bash.exec('purejsimage inspect geyser.jpg | jq -c .image')
console.log(stdout)
// {"bitDepth":8,"displayHeight":4000,"displayWidth":6000,"hasAlpha":false,"height":4000,"width":6000}
```

`OverlayFs` reads the folder and keeps new files in memory, so the folder does not change. Without `maxFileReadSize` it refuses
files over 10 MiB, and many photos and scans are larger.

| Command | What it does |
| --- | --- |
| `purejsimage inspect scan.tif` | Size, format, planes and units |
| `purejsimage view plan.tif --zoom 2100,900,800,600` | Write a picture that a model can look at, and say what it hides |
| `purejsimage view report.pdf --page 5` | Draw a PDF page |
| `purejsimage text report.pdf --page 5` | Read the text of a PDF page. `--json` adds pixel positions |
| `purejsimage cite report.pdf --find 23.4` | Show where a PDF says a value, as a small picture with the row and headings |
| `purejsimage convert photo.tif photo.webp --width 1024 --max-bytes 100000` | Another format, size or byte limit |

Flags, JSON answers and exit codes are the same as in the [command line](https://purejsimage.com/cli/) of PureJsImage. The
[formats](https://purejsimage.com/scientific-formats/) include JPEG, PNG, WebP, AVIF, JPEG XL, TIFF, PSD, PDF, DICOM and FITS.
HEIC pictures do not open here. `purejsimage --help` lists the commands in 7 lines, and `purejsimage view --help` shows the flags of one command.

For scanned PDFs, register `purejsimage({ words: readScan })`. The host chooses the
[reader](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scans.md) for `text` and `cite`.
The shell refuses `--words`. This needs a version of PureJsImage after 0.31.0.

A file named `-` is a pipe:

```sh
cat page.pdf | purejsimage inspect -
purejsimage convert scan.tif - --format png > scan.png
```

## Let the model see the picture

A shell returns text, so the model cannot see a picture through it. `view` writes the picture as a file and prints its name.
Your app needs a second tool that gives this file to the model. This is `look` with the [AI SDK](https://ai-sdk.dev) 7:

```ts
import { purejsimage } from '@purejsimage/just-bash'
import { tool } from 'ai'
import { Bash, OverlayFs } from 'just-bash'
import { z } from 'zod'

const fs = new OverlayFs({ root: './reports', maxFileReadSize: 256 * 2 ** 20 })
const bash = new Bash({ fs, cwd: fs.getMountPoint(), customCommands: [purejsimage()] })

export const tools = {
  bash: tool({
    description: 'Run a bash command. purejsimage --help lists commands for images and PDF pages.',
    inputSchema: z.object({ command: z.string() }),
    async execute({ command }, { abortSignal: signal }) {
      const { stdout, stderr, exitCode } = await bash.exec(command, signal ? { signal } : {})
      return { stdout, stderr, exitCode }
    },
  }),
  look: tool({
    description: 'Look at a picture, such as the one that purejsimage view wrote.',
    inputSchema: z.object({ path: z.string().regex(/\.(png|jpg)$/) }),
    execute: ({ path }) => bash.fs.readFile(bash.fs.resolvePath(bash.getCwd(), path), 'base64'),
    toModelOutput({ input: { path }, output: data }) {
      const mediaType = path.endsWith('.png') ? 'image/png' : 'image/jpeg'
      return { type: 'content', value: [{ type: 'file', mediaType, data: { type: 'data', data } }] }
    },
  }),
}
```

The model runs `purejsimage view report.pdf --page 2`, reads `"picture":"report-view-p2.png"` in the answer, and calls `look`
with this name. Our test does the same with the mock model of the SDK. Some providers send a picture from a tool as text. See
[which ones we checked](https://purejsimage.com/integrations/ai-sdk/).

## In other agent tools

These ran on December 24, 2026, without a real model.

| Host | Add the command | How the model sees the picture |
| --- | --- | --- |
| [bash-tool](https://github.com/vercel-labs/bash-tool) 1.3.19 | `createBashTool({ sandbox: bash })` | Add `look`. Its `readFile` returns text |
| [eve](https://eve.dev) 1.27.0 | See below | Its `read_file` shows PNG and JPEG up to 3 MiB |
| [Flue](https://flueframework.com) 2.3.1 | `useSandbox(bash(() => new Bash({ fs, customCommands: [purejsimage()] })))` | Its `read` returns text, so it needs a tool of your own |

In eve, put this in `agent/sandbox.ts`:

```ts
import { purejsimage } from '@purejsimage/just-bash'
import { defineSandbox } from 'eve/sandbox'
import { JustBashSandbox } from 'eve/sandbox/just-bash'

export const environment = JustBashSandbox.environment({
  experimental: { customCommands: [purejsimage()] },
})
export default defineSandbox(() => environment.open())
```

The `read` tool of [Cloudflare Computer](https://www.npmjs.com/package/@cloudflare/computer) 0.11.6 gives the model PNG, JPEG,
GIF, WebP and PDF files up to 3,670,016 bytes. Its own shell takes no commands from an option, so we have not run
`purejsimage` there.

## Options

```js
purejsimage({ limits: { maxInputBytes: 50_000_000, maxPixels: 100_000_000 } })
```

| Option | Default | Meaning |
| --- | --- | --- |
| `limits.maxInputBytes` | 256 MiB | Largest file that a command opens. `maxFileReadSize` of `OverlayFs` and `ReadWriteFs` counts too, and is 10 MiB by default |
| `limits.maxOutputBytes` | 64 MiB | Largest file that a command writes |
| `limits.maxPixels` and others | [defaults](https://github.com/PureJsImage/PureJsImage/blob/main/docs/inspect.md) | Pixels and decoded bytes. TIFF, DICOM, FITS and others that are read in parts do not count here. `limits.maxWorkingBytes` limits the memory for them |
| `fonts` | | Fonts for PDF files that leave theirs out. Without them such letters get a plain font, and the answer says so |

An agent cannot change these. `executionLimits` of just-bash count too: a command stops at `maxExecutionTimeMs` with exit code
124, and `maxInputBytes` and `maxOutputSize` can lower the limits above. The default time limit of just-bash is one hour, so set
a shorter one.

## Safety

- The command reads and writes only the file system of the shell. It opens no file of the computer that the shell does not
  show, and no URL. A test tries this with `..`, absolute paths, links and URLs.
- `view`, `text` and `convert` end with exit code 1 and one line on stderr when a file is damaged. `inspect` ends with exit code 2
  and says it in the JSON on stdout.
- The command runs in the process of your app, like all of just-bash. A large picture uses memory and time of this process.
- An image or a PDF can contain text that tries to give orders to the model.

## Another shell

This package is a thin layer over `runCommand` from `purejsimage/command`. Use that for a shell of your own:

```js
import { runCommand } from 'purejsimage/command'

const { stdout, stderr, exitCode } = await runCommand(['view', 'plan.tif'], {
  stat: async (path) => files.has(path) ? { bytes: files.get(path).length, folder: false } : undefined,
  read: async (path) => files.get(path),
  list: async () => [...files.keys()],
  write: async (path, bytes) => void files.set(path, bytes),
})
```

`files` is a `Map` from names to `Uint8Array`. `stdout` is a string, or bytes when the output file is `-`.

## Speed

On Node.js 26 the first `inspect` of a 24-megapixel JPEG took 75 ms, and `view` of it 1.8 s. `view` of a PDF page took 1.6 s, and
the process needed 188 MB at most. With only `ls` it needed 105 MB. Other programs used the computer at the time.

just-bash protects `Math` while a script runs, which slows the work on pixels. Without this part `view` of the JPEG took 1.0 s.
If you trust the other commands in your shell, you can turn it off:

```js
new Bash({
  customCommands: [purejsimage()],
  defenseInDepth: { enabled: true, excludeViolationTypes: ['math_mutation'] },
})
```

In a browser, the code loads when the command first runs: 52 kB gzipped for `--help`, 253 kB for a JPEG and 324 kB for a PDF page.

## Known problem in just-bash 3.6.5

`2>/dev/null` in front of a pipe can break piped bytes when a command writes to stdout and stderr. This also happens with
`cat a.png missing.png 2>/dev/null | wc -c`. `purejsimage convert a.tif -` writes to stderr only when it has something to say
about the new file. If you see `invalid stdout accounting`, write to a file first.

## Compatibility

| Package | Versions |
| --- | --- |
| just-bash | 3.6.5 was tested |
| PureJsImage | 0.31.0 or newer, below 1.0 |
| Node.js | 22 or later |

For the AI SDK without a shell, see [@purejsimage/ai-sdk](https://purejsimage.com/integrations/ai-sdk/). For the Pi coding agent, see [@purejsimage/pi](https://purejsimage.com/integrations/pi/).
