# Give an agent one file in a Dynamic Worker

## Quick Answer

For a fixed job, keep PureJsImage in the host and give the agent a binding. The agent gets the
result and pictures without seeing the original bytes. If it needs to choose its own operations,
send one JavaScript module and the file to a fresh isolate with the network off.

Copy [the example](../examples/cloudflare-dynamic-worker), run `npm install` in that folder with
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

Run `npm run module -- cite image.js` in the example folder. Read `image.js` as UTF-8 outside
the isolate and set `modules['image.js']` to that string. Use the raw text. Gzip is useful for
storage. There is no install step inside the isolate.

[The script](../examples/cloudflare-dynamic-worker/module.ts) uses esbuild with the browser
exports, ESM and no code splitting. It checks for imports left after bundling. To use a checkout,
run `npm run build` at the repository root first and add `--checkout` after the output path.
Run `node sizes.ts` and `node sizes.ts --checkout` to repeat these counts in bytes.

| Job | Example export | npm 0.31.0 | Gzip | Checkout | Gzip |
| --- | --- | ---: | ---: | ---: | ---: |
| thumbnail | JPEG to width 800 | 245,237 | 90,370 | 245,508 | 90,605 |
| page | Page 1 to PNG | 991,895 | 384,927 | 1,023,264 | 398,818 |
| cite | Value and citation | 4,878,982 | 1,715,964 | 5,317,852 | 1,873,321 |
| plane | Sum one TIFF plane | 397,355 | 137,079 | 398,614 | 138,710 |
| command | All commands | 5,140,568 | 1,819,481 | 5,476,201 | 1,933,947 |

The first four export `run(file)` and the functions used to write it. The command module exports
`runCommand`. Supply `stat`, `read`, `list` and `write` over a private map of files. We ran
`inspect`, `text` and `view` on the sample PDF with both builds. Keep the generated files in
the application that loads the agent. The npm package needs no extra copy.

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

## Clocks and missing APIs

None of the five bundles had a remaining dynamic import, `eval` or `new Function`.
The browser adapter uses `import.meta.url` to start an optional JPEG XL Worker. With no
`Worker` the guard skips it. Leave `threads` unset. These modules expect browser primitives.
The PDF code uses `performance.now()` and can use `MessageChannel` to yield. A sandbox without
these needs separate testing. There is no shell, native decoder or local file path to open.

**A timer cannot stop a running loop.** In local workerd, 100 million square roots took 185 ms
on both clocks. A 1 ms abort timer had still not fired. With `Date.now()` and `performance.now()`
held still, the same loop reported 0 ms and `Turns.due` stayed false. Expect this between I/O
in a Worker. The integrations' `timeLimit` uses a timer and a clock. Neither it nor `Turns`
gives a CPU bound here. Keep byte, pixel and step limits and use a runtime that stops runaway code.

## Local measurements

On 27 December 2026 we ran the checkout on a shared Linux machine with an Intel Core i7-10700,
Node.js 26.15.1, Miniflare 5.20261208.1 and workerd 1.20261208.1. It was busy. Each cell gives
the median of seven runs and the full range. The order of the designs alternated.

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
62 ms in the agent and 61 ms through the binding. The JPEG timings overlapped. For every job the binding kept the agent near
1 MB and moved most of the memory cost to the host.

All four inputs fit below 128 MB in these samples. The largest reading in either isolate
was 32.8 MB. Local workerd does not enforce the limit. A larger file, a complex PDF or
several simultaneous requests could exceed it.

The JPEG was 6,000 by 4,000. The PDF was the two-row sample. The TIFF held 24 compressed
2,048 by 2,048 planes. The second averaged 64.5. We compared the thumbnail with ImageMagick, the page with
Poppler, the table with `pdftotext` and the plane with ImageMagick. Every run checked the
answer and picture hashes. The [benchmark](../benchmark/isolates) gives the commands and errors.

## Instructions to give the coding agent

```text
Write an ES module with one default async function.
With a binding, call tools.run() once and keep the answer and pictures.
With file bytes, import from './image.js' and use only the supplied bytes.
Return { answer, pictures } with pictures as an array of Uint8Array.
Keep the result below 1 MB after base64. Use a small region if needed.
Keep notes and citations. If found is unclear or no, say why.
There is no shell, npm or network. Timers cannot stop a loop.
```
