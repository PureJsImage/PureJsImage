# Give an agent one file in a V8 isolate

## Quick Answer

An isolate is a separate copy of the JavaScript engine with its own memory and globals.
The host decides which files and functions the agent can use.

For a fixed job, keep PureJsImage in the host and give the agent a binding, a function it can call once. The agent gets the
result and pictures without seeing the original bytes. If it needs to choose its own operations,
send one JavaScript module and the file to a fresh isolate with the network off.

Copy [the example](../examples/cloudflare-dynamic-worker), run `npm ci` in that folder with
Node.js 26, then run `npm start`. It checks a value in a generated PDF. Look for 23.4 under
Power (dBm) in the 5.8 GHz row on page 1. Open `evidence.png` to check it. Try
`npm start -- --binding` for the same answer with the library in the host.

The example runs locally in workerd. We have not deployed it. [Cloudflare Dynamic
Workers](https://developers.cloudflare.com/dynamic-workers/) need the Workers Paid plan.

## What the agent writes

With the library in the agent, the host provides `./image.js` and passes a single Uint8Array.
This module checks a proposed value. It keeps the reason, citations and notes even when the
answer is unclear.

```js
import { cite } from './image.js'

export default async file => {
  const { picture, ...answer } = await cite(file, {
    page: 1, find: '23.4', near: '5.8 GHz', format: 'png',
    limits: { maxWorkingBytes: 32000000, maxPageSteps: 50000000 }
  })
  return { answer, pictures: picture ? [picture.bytes] : [] }
}
```

With the library in the host, the entire agent can be `export default tools => tools.run()`.
The host fixes the question in [jobs/cite.ts](../examples/cloudflare-dynamic-worker/jobs/cite.ts).
The binding has two methods. `size()` gives the byte count before the operation. `run()`
uses the file once. The host removes it from the map before starting work.

## Make one file for the isolate

For PDFs only, use `purejsimage/cite/pdf`. This needs version 0.33.0 or newer.
For other files or earlier versions, use `purejsimage/cite` in both imports.
For the test recorded at `582dd9bdb`, we ran esbuild on Node.js 26.15.1 to bundle the
[citation job](../examples/cloudflare-dynamic-worker/jobs/cite.ts) for browsers. After
minification the PDF bundle was 1.76 MB and the general bundle was 5.56 MB.

With just `purejsimage` and `esbuild` installed, run this in a POSIX shell to make the citation
module. The [five commands](https://purejsimage.com/guides/isolates/#build) each replace `image.js`.

```sh
npx esbuild --bundle --platform=browser --format=esm --target=es2024 --minify --loader=ts --tsconfig-raw='{}' --outfile=image.js <<'TS'
import { cite } from 'purejsimage/cite/pdf'

export { cite, openCitation } from 'purejsimage/cite/pdf'

export async function run(file: Uint8Array) {
  const { picture, ...answer } = await cite(file, {
    find: '23.4',
    near: '5.8 GHz',
    page: 1,
    format: 'png',
    limits: { maxWorkingBytes: 32_000_000, maxPageSteps: 50_000_000 },
  })
  return { answer, pictures: picture ? [picture.bytes] : [] }
}
TS
```

In the example folder, use `npm run module -- cite-pdf image.js --checkout` after building the
checkout. For the general entry in the installed package use `npm run module -- cite image.js`.
Read `image.js` as UTF-8 outside
the isolate and set `modules['image.js']` to that string. Use the raw text. Gzip is useful for
storage. There is no install step inside the isolate.

[The script](../examples/cloudflare-dynamic-worker/module.ts) uses esbuild with the browser
exports, ESM and no code splitting. It checks for imports left after bundling. To use a checkout,
run `npm run build` at the repository root first and add `--checkout` after the output path.

Use `run(file)` for thumbnail, page, cite, cite-pdf and plane. For `runCommand`, supply `stat`, `read`,
`list` and `write` over a private map of files.

## What the agent can reach

[The host](../examples/cloudflare-dynamic-worker/worker.ts) accepts at most 16 KiB of code and
12 MB of file data. It passes a new request with no caller headers. It sets `globalOutbound: null`
and gives the agent no host environment bindings. In the binding design it passes only the
request's tools through the entrypoint properties. The agent can copy everything it sees into
its output or logs. It can lie about the answer. Check a [citation](cite.md) against the original
file in trusted code before acting on it.

- Use `LOADER.load(config)` for untrusted code. The benchmark uses
  `LOADER.get(session, () => config)` for a private run. A warm agent can remember prior files
  and change globals. Never share an ID across users, jobs or code changes. Leave `SESSION`
  empty for uploads.
- Set `limits: { cpuMs: 3000, subRequests: 4 }` as a starting point for the agent. Protect the
  host separately. Work done by the binding uses the host's resources. Use fixed operations,
  bound their work and limit concurrent requests.
- The host counts the response bytes and refuses more than 1 MB including base64. It discards
  agent headers. Treat the body as untrusted. Smaller pictures leave room for the answer.
  The cap cannot prevent a large allocation inside the agent.
- In the [local test](../examples/cloudflare-dynamic-worker/check.ts) the agent could not fetch
  from a live loopback listener, import a host file, read host bindings or keep an upload for
  the next request. The Worker refused a second call on one binding, a large reply and a PDF
  drawn with only 1,024 working bytes. A watchdog outside workerd killed the
  test process running an endless loop. This does not establish enforcement of a deployed CPU limit.

## A host with only JavaScript

To run the sample PDF and TIFF jobs without browser APIs, use version 0.33.0 or newer.
Use a browser bundle and give it a Uint8Array made in its own context.
These results apply to the four sample inputs. Other fonts, metadata or embedded pictures can
need more APIs. Version 0.32.0 still needs browser APIs for page, cite and plane.

| Browser import | What the sample needs beyond ECMAScript |
| --- | --- |
| `purejsimage/browser` with a codec | None for the JPEG thumbnail or TIFF plane |
| `purejsimage/convert` | None for a plain PNG, collected or sent to a sink. TextDecoder for data files such as FITS, DICOM and NumPy |
| `purejsimage/pdf-pages`, `purejsimage/cite`, `purejsimage/cite/pdf` | None for the sample page or citation. TextDecoder for a Chinese, Japanese or Korean font without ToUnicode |
| `openView` from `purejsimage/browser` | AbortController, AbortSignal and TextDecoder for a PNG |
| `purejsimage/command` | AbortController, AbortSignal, TextEncoder and TextDecoder |
| A reader, codec or `purejsimage/tools` alone | TextDecoder for text in a header, DecompressionStream to inflate, Blob for compressed buffers, CompressionStream to stream PNG output |

Complete imports use the host streams first. When a stream is absent they load JavaScript
compression on demand. The page sample combines `pdf-pages` with `tools` in one bundle.
They share the same compression code. A single reader without it throws an `ImageError`
at the call. For example, `Provide DecompressionStream.` has code `UNSUPPORTED_OPERATION`
and `details.missing` is `DecompressionStream`.

Allow up to 512 KiB per JavaScript Deflate encoder and 68 KiB per decoder for buffers,
including one output chunk. Count the input and any output you keep separately.
A PNG can have different compressed bytes with the same pixels.

At `582dd9bdb` on Linux x64 we ran six calls per job in isolated-vm 7.0.3 with no added globals.
We used [Old Faithful, the two-row PDF and the 24-plane TIFF](../benchmark/isolates/inputs.mts).
At 16 MB the thumbnail and page passed. The citation and TIFF plane failed to allocate
a buffer. At 32, 64 and 128 MB all four passed. Other files can need more memory.

In the example folder of a built checkout, run `npm run module -- cite-pdf image.js --checkout`.
Save this as `check.mjs` there. It reads the two-row PDF that the example makes.

```js
import { createContext, runInContext, SourceTextModule } from 'node:vm'
import { readFileSync } from 'node:fs'
import { report } from './sample.ts'

const context = createContext()
const image = new SourceTextModule(readFileSync('image.js', 'utf8'), { context })
await image.link(() => { throw Error('Bundle every import') })
await image.evaluate()
const file = runInContext('Uint8Array', context).from(report())
const { answer } = await image.namespace.run(file)
console.log(answer.found, answer.reason)
```

Run `node --experimental-vm-modules check.mjs` with Node.js 26. Look for `yes` and 23.4.
Use this test only with trusted code. A Node.js VM context
lets you check for missing globals. It does not keep hostile code away from the host.

For a JPEG, run `npm run module -- thumbnail image.js` with version 0.32.0 or newer.
Save this as `thumb.mjs` and run `node --experimental-vm-modules thumb.mjs`.
Check that `thumb.jpg` is 800 pixels wide. The job enlarges small photos.

```js
import { createContext, runInContext, SourceTextModule } from 'node:vm'
import { readFileSync, writeFileSync } from 'node:fs'

const context = createContext()
const image = new SourceTextModule(readFileSync('image.js', 'utf8'), { context })
await image.link(() => { throw Error('Bundle every import') })
await image.evaluate()
const file = runInContext('Uint8Array', context).from(readFileSync('photo.jpg'))
const { pictures } = await image.namespace.run(file)
writeFileSync('thumb.jpg', pictures[0])
```

If a job reports `UNSUPPORTED_OPERATION`, supply the named API or keep the job in the host.
For commands check the exit code and read `stderr` too. None of the jobs needs a timer,
`Response` or `crypto`. All four samples finish on microtasks alone in the bare context. When the host provides
compression streams, let it run stream callbacks. Repeatedly draining promises can leave that work waiting forever.

`engine/turn.ts` uses Date when there is no performance clock. It uses MessageChannel to yield.
Without it, the code uses a timer if available, or a resolved promise. The last choice lets other microtasks run.
It cannot give a timer or an outside message a turn. Leave `threads` unset. The browser adapter
skips the optional JPEG XL Worker when there is no Worker.

## Instructions to give the coding agent

```text
Write an ES module with one default async function.
With a binding, call tools.run() once and keep the answer and pictures.
With file bytes, import from './image.js' and use only the supplied bytes.
Return { answer, pictures } with pictures as an array of Uint8Array.
Keep the result below 1 MB after base64. Ask before reducing the picture.
Keep notes and citations. If found is unclear or no, say why.
There is no shell, npm or network. Timers cannot stop a loop.
```

## Checks and limits

The citation uses `limits.maxWorkingBytes` and `limits.maxPageSteps`. They cover work inside
the job. The host must still budget for the module, upload, response and concurrent requests.
For a photo, [limit one conversion](image-memory.md) with `maxManagedBytes`.
This needs version 0.33.0 or newer. If the plan
refuses before writing, retry once with a sink only when it offers `sameOutput: true`.
Otherwise stop, report the requirement or reason and ask.

**A timer cannot stop a running loop.** In the local workerd test recorded at
`ca14c09ad`, a loop of 100 million square roots took 185 ms on both clocks. A 1 ms abort timer had still not fired. With `Date.now()` and `performance.now()`
held still, the same loop reported 0 ms and `Turns.due` stayed false. Expect this between I/O
in a Worker. The integrations' `timeLimit` uses a timer and a clock. Neither it nor `Turns`
gives a CPU bound here. Keep byte, pixel and step limits and use a runtime that stops runaway code.

In the [bare context test](../benchmark/isolates/bare.mts) at `3dc11b73c` on Linux with
Node.js 26.15.1, the bare context and Node.js gave the same answers, command output and JPEG bytes.
The PNGs had the same dimensions and decoded pixels. The compressed bytes also matched
when both runs used Node's `CompressionStream`. Each job ran in a fresh worker with
`maxOldGenerationSizeMb: 128`. This limits the old generation of the V8 heap. Array buffers can
live outside it. It gives no bound on total memory. All four samples finished before the first
`setImmediate` callback with the JavaScript fallback. See the [test commands](../benchmark/isolates/README.md#bare-context).

### Node compile cache

The [Node module compile cache](https://nodejs.org/api/module.html#module-compile-cache)
is off by default in Node.js 26.15.1. It saves compiled code on disk. A later process can
reuse it if the directory and the code are still there.

The test recorded at `d3e29b00f`
used Node.js 26.15.1 and the [768-byte PDF](../examples/cloudflare-dynamic-worker/sample.ts).
We ran the citation job twice per process in a fresh Linux cgroup with a
128 MiB limit and no swap. The median cgroup peak over three trials was 116.7 MiB with
the cache off, 117.4 MiB on first use and 73.2 MiB on reuse. At the end of each run the
file charge was zero. The largest change was in anonymous memory.

Run this from the root of a [built checkout](../benchmark/isolates/README.md) on Linux with a
systemd user session. The first two Node commands make the citation module and the PDF. The last
two share a new cache directory. Compare `cgroupPeakBytes` in the three lines of JSON.

```sh
export PJI_LIMIT_MB=128 PJI_ASSETS=$(mktemp -d)
node examples/cloudflare-dynamic-worker/module.ts cite "$PJI_ASSETS/cite.mjs" --checkout
node -e "import { report } from './examples/cloudflare-dynamic-worker/sample.ts'
process.stdout.write(report())" > "$PJI_ASSETS/cite.bin"
cache=$(mktemp -d)
env -u NODE_COMPILE_CACHE NODE_DISABLE_COMPILE_CACHE=1 node benchmark/isolates/hosts/run.mts cgroup cite 2 memory
env -u NODE_DISABLE_COMPILE_CACHE NODE_COMPILE_CACHE="$cache" node benchmark/isolates/hosts/run.mts cgroup cite 2 memory
env -u NODE_DISABLE_COMPILE_CACHE NODE_COMPILE_CACHE="$cache" node benchmark/isolates/hosts/run.mts cgroup cite 2 memory
```

## Module sizes

We bundled the five [example jobs](../examples/cloudflare-dynamic-worker/jobs) for browsers
with esbuild in Node.js. None had a remaining dynamic import, `eval` or `new Function`.
The counts are in bytes. Run `node sizes.ts` in the example folder for the installed version.

| Job | Example export | npm 0.33.0 | Gzip | npm 0.34.0 | Gzip |
| --- | --- | ---: | ---: | ---: | ---: |
| thumbnail | JPEG to width 800 | 251,028 | 94,422 | 250,144 | 94,849 |
| page | Page 1 to PNG | 1,070,255 | 421,676 | 1,071,652 | 422,571 |
| cite | Value and citation | 5,560,392 | 1,982,030 | 5,596,038 | 1,996,447 |
| plane | Sum one TIFF plane | 401,174 | 142,191 | 399,857 | 142,450 |
| command | All commands | 5,765,584 | 2,060,551 | 5,918,261 | 2,120,030 |

## Local measurements

On 27 December 2026 we ran the development checkout for 0.32.0 on a shared Linux machine
with an Intel Core i7-10700, Node.js 26.15.1, Miniflare 5.20261208.1 and workerd 1.20261208.1.
Each cell gives the median of seven runs and the full range. The order of the designs alternated.

The host was ready. Cold means the first call to a new agent. Warm means the next call.
Load uses a one-byte input and does no image work. Total includes loading, the upload and
reading the reply. Each pair starts a fresh workerd process. All times are in ms.

| Job | Library in | Cold load | Warm load | Cold total | Warm total |
| --- | --- | ---: | ---: | ---: | ---: |
| empty | agent | 12 (10–22) | 6 (4–12) | 13 (11–27) | 5 (3–9) |
| thumbnail | agent | 38 (30–65) | 6 (3–28) | 1211 (683–1734) | 835 (543–1261) |
| thumbnail | host | 16 (12–34) | 5 (4–14) | 1055 (602–1211) | 862 (579–1253) |
| page | agent | 106 (96–137) | 5 (3–23) | 220 (210–326) | 50 (44–56) |
| page | host | 11 (8–18) | 4 (3–24) | 142 (127–172) | 49 (45–80) |
| cite | agent | 332 (286–352) | 4 (2–4) | 511 (469–575) | 62 (47–68) |
| cite | host | 11 (8–16) | 3 (2–4) | 221 (183–256) | 61 (46–79) |
| plane | agent | 38 (33–42) | 4 (3–5) | 156 (137–190) | 90 (77–115) |
| plane | host | 12 (8–14) | 4 (4–5) | 134 (118–173) | 85 (60–120) |

CPU counts the whole workerd process in 10 ms ticks. A zero can mean less than one tick.
Memory is the largest JavaScript heap plus backing storage observed in a separate inspector
run, in decimal MB. The inspector attaches after loading and samples on array allocations,
before work and after it. It can miss short peaks and native allocations.

| Job | Library in | Cold CPU (ms) | Warm CPU (ms) | Host MB | Agent MB |
| --- | --- | ---: | ---: | ---: | ---: |
| empty | agent | 10 (0–10) | 0 (0–10) | 2.8 (2.8–2.8) | 0.7 (0.7–0.7) |
| thumbnail | agent | 930 (850–980) | 690 (590–710) | 4.7 (4.7–4.7) | 6.6 (6.2–7.2) |
| thumbnail | host | 940 (810–960) | 700 (620–720) | 7.6 (6.7–7.8) | 0.8 (0.8–0.8) |
| page | agent | 270 (260–290) | 80 (80–90) | 4.8 (4.8–4.8) | 10.7 (10.7–13.3) |
| page | host | 190 (170–190) | 80 (70–90) | 9.2 (9.2–11.9) | 1.0 (1.0–1.0) |
| cite | agent | 640 (590–700) | 80 (60–80) | 13.4 (13.4–13.4) | 29.9 (24.7–32.1) |
| cite | host | 340 (290–360) | 80 (70–90) | 23.7 (23.4–27.8) | 0.8 (0.8–0.8) |
| plane | agent | 180 (160–210) | 110 (90–140) | 3.5 (3.5–3.5) | 31.0 (29.3–31.1) |
| plane | host | 160 (150–190) | 100 (50–130) | 31.3 (30.9–32.8) | 0.7 (0.7–0.7) |

The binding saved the most on a cold citation, from 511 to 221 ms. Warm citations took
62 ms in the agent and 61 ms through the binding. For the citation, the median of the largest
memory samples fell from 29.9 to 0.8 MB in the agent and rose from 13.4 to 23.7 MB in the host.
The JPEG timings overlapped.

The largest sample in either isolate was 32.8 MB. Local workerd does not enforce
the 128 MB limit. A larger file, a complex PDF or several simultaneous requests could exceed it.

The Old Faithful JPEG was 6,000 by 4,000. The PDF was the two-row sample. The TIFF held 24 compressed
2,048 by 2,048 planes. The second averaged 64.5. We compared the thumbnail with ImageMagick, the page with
Poppler, the table with `pdftotext` and the plane with ImageMagick. Every run checked the
answer and picture hashes. The [benchmark](../benchmark/isolates) gives the commands and errors.
