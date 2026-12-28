# Check a PDF value in a Dynamic Worker

Copy this folder. With Node.js 26, install the development tools once with `npm install`. Then run
the sample locally with one command.

```sh
npm start
```

The sample makes a PDF with two rows. Check the output for `"found": "yes"`, page 1, row `5.8 GHz`,
heading `Power (dBm)` and value `23.4`. Open `evidence.png` to see the cells. The command replaces
that file on the next run.

- `npm start` gives the uploaded file and the library to the agent in [demo.ts](demo.ts).
- `npm start -- --binding` keeps both in the host. The agent calls `tools.run()` once.
  [jobs/cite.ts](jobs/cite.ts) fixes the question and the limits.
- In a built checkout, `npm start -- --checkout` uses `purejsimage/cite/pdf` for the sample.
  Run `npm run module -- cite-pdf image.js --checkout` to save this bundle. Use `cite` in place of
  `cite-pdf` for other file types or if your installation lacks the PDF entry.

## Supply the agent and file

Save this as `agent.js` next to a JPEG called `photo.jpg`.

```js
import { run } from './image.js'
export default file => run(file)
```

Run `node demo.ts thumbnail agent.js photo.jpg`. The JSON on standard output holds `answer` and
`pictures`, an array of base64 strings. The first picture is the JPEG scaled to 800 pixels wide.
For the binding version, replace both lines with `export default tools => tools.run()` and add
`--binding` to the command. Use only code you trust with the local runner. An endless loop can
block local workerd. The test uses a separate watchdog.

[local.ts](local.ts) starts workerd with a Worker Loader named `LOADER`. It sends a POST to
[worker.ts](worker.ts) with the UTF-8 module followed by the file. `Agent-Bytes` gives the byte
length of the module. `Content-Length` covers both. The module can have 16,384 bytes, the file
12,000,000 and the answer 1,000,000 with its base64 pictures. A larger one gets HTTP 413. A client
that is still sending can lose that answer, so check the size first. The host sends a new request to
the Dynamic Worker without the caller's headers. It gives it no outbound network access. Only the
test starts both hosts at once.

## Check it

Run `npm run typecheck` and `npm test` on Linux. The test compares a page in both designs and checks
network access, host bindings, other files, retained state, repeated calls, malformed code, size
limits, a small drawing budget and a loop that never returns. Inside a built checkout use
`npm test -- --checkout` for the local library.

Read the [guide](../../docs/isolates.md) for module sizes, benchmarks and limits. This is a local
example. It has no authentication, rate limit or protection against concurrent requests. Never
serve it as a public endpoint.
