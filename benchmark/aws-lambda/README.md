# Run the packed handler on Linux

Run this from the repository root with Node.js 26, npm, tar, a user systemd service manager,
cgroup v2 and permission to run `unshare -rn`. Use a new result folder. The command only reads
local files. Leave the build unchanged while it runs.

```sh
npm run build
pack=$(npm pack ./.tmp/package --ignore-scripts --offline --loglevel=error --pack-destination "$TMPDIR")
node benchmark/scripts/prepare-corpus.ts rgba-gradient-4000x3000
node benchmark/aws-lambda/local.ts "$TMPDIR/$pack" \
  benchmark/corpus/files/rgba-gradient-4000x3000.png "$TMPDIR/local" 3
```

The last argument is the trial count. The default is one. You can point the second argument at
a copy of the same generated PNG. The runner checks its hash. Use only trusted archives.

| Job | Input | Checked output |
| --- | --- | --- |
| `thumbnail` | 6000 × 4000 [geyser.jpg](../agent-tasks/inputs/geyser.jpg) | 800 × 533 JPEG |
| `png-resize-jpeg` | 4000 × 3000 RGBA gradient | 1024 × 768 JPEG at quality 80 over white |
| `page` | [sample report](../../examples/cloudflare-dynamic-worker/sample.ts), page 1 | page notes and an 800 × 400 PNG |

[The local runner](local.ts) unpacks the archive into a temporary consumer. It prints the
version, resolved paths relative to that package and archive SHA-256. Each row also records the
job module hash. The module imports the package at runtime. The two [matrix jobs](../isolates/check.mts)
check the answer and JPEG bytes or decoded PNG pixels. The PNG resize uses the original
[handler](handler.ts) recipe and checks the encoded JPEG against its original SHA-256.
The last verified file for each job and [matrix JSON](../isolates/result.ts) `result.json`
go in the result folder. Check the row count against `configuration.planned` and every status.
An unexpected row sets exit code 1. A killed process alone cannot tell you why it died.
Run `node benchmark/isolates/matrix.mts --report "$TMPDIR/local/result.json"` to group trials
by job and tier. The matrix field `settings.limitMB` gives the local limit in MiB.

## Read a local result

**These are local cgroups. Lambda is untested.** Each job starts a fresh Node process per
trial at 128, 256, 512, 1024, 1769 and 2048 MiB. The process checks the memory ceiling,
zero swap allowance and a quota of one CPU. Each scope gets a new network namespace.
The quota allows one CPU worth of work across cores. Lambda changes CPU with memory.

- `loadMs` times the job import. `firstMs` and `warmMs[0]` time compute with the same module.
  Node startup is outside these clocks. The first call includes any lazy imports.
- `measurements` gives each call's process CPU time, file read, output validation, file write
  and output bytes. File writes can stay in the page cache. These times say nothing about S3.
- RSS and cgroup peaks are cumulative through each checked call, including the checker.
  The process can map shared pages charged to another cgroup. The group can also pay for
  file cache. Keep the two counters separate. For several trials report medians for times
  and the highest observed peaks. Keep failures in the table.

## Optional AWS Lambda checklist for Aaron

Hosted status is **untested**. Only run with separate approval and a cost cap. The existing
[stack](stack.ts) and [runner](run.ts) cover a different set of jobs and sizes. They import
source code and lack the PDF job. Do not use their output for this comparison.

1. Pick one region and one supported Node runtime. Record date, runtime patch, architecture,
   commit, package and input hashes, zipped and unzipped sizes, timeout and storage settings.
   In a disposable directory install the same tarball offline with scripts disabled. Place
   the [thumbnail](../../examples/cloudflare-dynamic-worker/jobs/thumbnail.ts),
   [page](../../examples/cloudflare-dynamic-worker/jobs/page.ts) and [PNG](png.ts) modules
   beside that install. Compile each to ESM with esbuild for Node with `packages: 'external'`.
   Include [resize.ts](resize.ts) in the PNG build. Check each public import from the staged
   module against the installed package. Include the install in the zip.
2. Wrap each `run(bytes)` in a separate handler. Keep the module in memory between calls.
   Read a fixed input key, check its hash, call the job and write the one picture to a
   per-request key. Return the answer, key, byte count, SHA-256, process peak RSS and separate
   read, compute, check and write times. Record a module UUID and invocation number. Keep S3
   outside compute. Use the same SDK version throughout. Validate the saved file on the client.
3. Use a private temporary bucket in the same region. Block public access. Precreate short-lived
   log groups. Allow the function role only `s3:GetObject` on its input, `s3:PutObject` on its
   output prefix and log stream creation and writes in its group. Grant the caller invoke
   access to the test functions and read access to their outputs and reports. Use synchronous
   calls, no public URL or triggers. Bound concurrency, calls and timeouts before starting.
4. On x86_64 start with the narrow thumbnail at 128 MB. Try each job at 256, 512 and 1024 MB.
   Include 128 MB for the other jobs if testing the floor. Optionally add 1769 MB.
   Repeat 512 MB on arm64 with identical artifacts. AWS documents one vCPU equivalent
   at 1769 MB in [Lambda memory settings](https://docs.aws.amazon.com/lambda/latest/dg/configuration-memory.html).
5. For each cell request a fresh version and invoke twice in series. Repeat for three pairs.
   Match request IDs to [REPORT fields](https://docs.aws.amazon.com/lambda/latest/dg/nodejs-logging.html).
   Record Init Duration when present, Duration, Billed Duration, Memory Size and Max Memory Used.
   Missing init stays null. Verify reuse by UUID and sequence. Separate replaced environments.
   Provider memory can cover earlier calls in that environment. Keep errors and timeouts.
6. Check all answers, dimensions and hashes against the local controls, including page RGBA.
   Record total latency and actual cost by region and architecture including storage and calls.
   Report the smallest tested tier that passed separately from the lowest measured cost.
7. Even on failure, remove test functions, versions, aliases, log groups, test objects and
   versions, bucket, policies and role. Verify the inventory is empty and billing has stopped.
