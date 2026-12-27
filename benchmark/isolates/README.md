# Run the Dynamic Worker benchmark

Use Linux and Node.js 26. From the repository root, build the checkout and install the tools
in the [example](../../examples/cloudflare-dynamic-worker).

```sh
npm run build
npm install --prefix examples/cloudflare-dynamic-worker
npx tsc -p benchmark/isolates
node benchmark/isolates/run.mts
```

For one job append `empty`, `thumbnail`, `page`, `cite` or `plane`. Let the run finish before
rebuilding. It reads the built package as it goes. The full run starts 189 local workerd processes
in sequence. Each of seven rounds uses a fresh process for each of three measurements per design.
The empty control runs in just one design. The order of the two designs alternates.

- `load` measures a request with the same agent code and a one-byte input. The agent loads
  the module or asks the binding for the size. It returns `ok` without running the job.
- `time` measures the complete request through the last response byte. Both arrays hold
  cold wall time, cold CPU, warm wall time and warm CPU in ms. The host is running already.
  The first request creates the agent with `get`. The second reuses the same ID and code.
  CPU includes all workerd threads, measured with Linux process ticks. A tick here was 10 ms.
- `memory` holds the largest observed heap plus backing storage in MB for the host and agent.
  The inspector attaches after the one-byte request. It samples before and after the job and
  pauses after about 2 MB of typed array allocations. It can miss short peaks, native memory
  and allocations during module loading. Inspector pauses stay out of the timing runs.

The final rows give medians and ranges. The columns after the design are cold and warm load,
cold and warm total time, cold and warm CPU, host MB and agent MB.

## Check the answers

Every run compares the whole response with the first checked response. Pictures also have pinned
SHA-256 hashes in [run.mts](run.mts). If one changes, look at the picture before updating the hash.
The inputs and their hashes are printed at the start of each group.

- The JPEG in `benchmark/agent-tasks/inputs` is 6,000 by 4,000 pixels. Its thumbnail is 800 by
  533. The normalized root mean square error against ImageMagick `-resize 800x` was 0.0200.
- [sample.ts](../../examples/cloudflare-dynamic-worker/sample.ts) makes the 200 by 100 point PDF.
  The page at width 800 is 800 by 400. Its error against `pdftoppm -scale-to 800 -png` was
  0.0890. The PDF omits Helvetica and the answer reports the replacement. `pdftotext -layout`
  put 23.4 in the 5.8 GHz row under Power (dBm). The test checks those words and the picture.
- [inputs.mts](inputs.mts) makes a TIFF of 24 grayscale planes of 2,048 by 2,048, one Deflate
  strip per plane. The second repeats samples 1 through 128. ImageMagick gave the same mean,
  64.5. The job sums the red bytes after decoding that plane as RGBA.

See the [measurements](../../docs/isolates.md) and limits before using the numbers.
