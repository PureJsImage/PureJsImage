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

**These are local cgroups, not Lambda.** Each job starts a fresh Node process per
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

## Run it on AWS Lambda

[The hosted runner](hosted.ts) compares two packed versions on real functions in `us-east-1`.
It creates resources in your AWS account and they cost money, so get approval for the account
first.

```sh
AWS_PROFILE=your-profile node benchmark/aws-lambda/hosted.ts \
  "$TMPDIR/baseline.tgz" "$TMPDIR/$pack" "$TMPDIR/hosted" 3
node benchmark/isolates/matrix.mts --report "$TMPDIR/hosted/result.json"
```

Add job names after the trial count to run only those, for example `3 thumbnail,cite`.
[The job list](hosted-jobs.ts) has a photo thumbnail, three sizes of one photo, a resize with a
memory limit, a PNG resize, a PDF page, a citation, three table questions, a TIFF plane, a
comparison of two screenshots and a search for a crop in a photo.

There are three builds of each job. `baseline` and `candidate` install the package beside the job.
`bundled` puts the candidate and the job in one file. The runner first runs every job locally and
keeps the answer and pixels. A job that the older version cannot run is marked `skipped`.

It makes one private bucket and one [stack](hosted-stack.ts) with a role, 15 functions and
their log groups. All names start with `pji-lambda-bench-`. Each build gets functions with
128, 256, 512 and 1769 MB on x86_64 and 256 MB on arm64. No function has a public URL.
The role can read the inputs, write outputs and write its own logs. The runner calls at most nine
functions at the same time and stops a call after two minutes.

Each trial changes a setting of the function, so that Lambda starts a new environment. It then
calls the function once cold and five times warm. The [handler](hosted-handler.ts) reads the input from the bucket, runs
the job and saves the pictures. The runner downloads them and compares the answer and the pixels
with the local run. It also checks that all six calls ran in the same environment.
A trial that lost its environment is marked `untested`.

At the end, and after an error, the runner deletes everything it made. If the runner itself is
stopped, use the command it printed at the start:

```sh
AWS_PROFILE=your-profile node benchmark/aws-lambda/hosted.ts --cleanup pji-lambda-bench-NAME
```

## Read a hosted result

- **Compare warm calls first.** `timing.warmMs` has the compute times of the five warm calls. Several
  calls are needed, because the second call of a process can still take twice as long as the fifth.
- `timing.firstMs` is the first call. `loadMs` is the import of the job. The bucket is not included.
- `measurements` has what Lambda reports: `firstInitMs`, and for the first call and the median warm
  call `DurationMs` and `BilledMs`. Duration includes reading and writing the bucket.
- `maxMemoryBytes` is the highest memory use that Lambda saw in the environment.
- Lambda gives a function less CPU below 1769 MB. Times at different sizes are not comparable
  with one CPU on a desktop computer.
- A function that runs out of memory stays in the table as `killed` or `failed`.

The older [stack](stack.ts) and [runner](run.ts) cover other jobs. They import source code and
have no PDF job, so do not use them to compare two packages.

## Results

<!-- numbers: lambda-results.json -->
On 28 December 2026 we ran five trials per setting in `us-east-1` with Node.js v24.24.0 on x86_64
and arm64. This table shows x86_64. Dev is the development version after 0.32.0 at `c46713f30`.
Both packages report 0.32.0. A time is the median trial of warm calls with the package installed.
"Unclear" means that the slowest trial of one version overlaps the fastest trial of the other.

| Job | 0.32.0 ms at 256 MB | Dev ms at 256 MB | Change | Dev ms at 1769 MB | Dev peak MiB at 256 MB | Bundled peak MiB at 256 MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `thumbnail` | 3121 | 2202 | -29% | 322 | 148 | 200 |
| `thumbnail-warmup` | 3161 | 2202 | -30% | 311 | 156 | 202 |
| `sizes` | 11880 | 6742 | -43% | 994 | 156 | 152 |
| `limit` | skipped | 2223 | N/A | 339 | 150 | 199 |
| `png-resize-jpeg` | 7123 | 6652 | -7% (unclear) | 931 | 177 | 177 |
| `page` | 502 | 405 | -19% (unclear) | 55 | 144 | 195 |
| `cite` | 2321 | 2046 | -12% (unclear) | 205 | 184 | 181 |
| `questions` | 13498 | 5087 | -62% | 482 | 197 | 234 |
| `plane` | 1144 | 1171 | +2% (unclear) | 165 | 199 | 194 |
| `compare` | 3001 | 1549 | -48% | 191 | 144 | 193 |
| `locate` | 6261 | 6132 | -2% (unclear) | 865 | 166 | 201 |

`thumbnail`, `thumbnail-warmup`, `sizes`, `questions` and `compare` were faster at every memory
size on x86_64. On arm64 the same jobs were faster, except that `thumbnail-warmup` was unclear.
The other jobs showed no clear change. The pixels changed slightly for `thumbnail`,
`thumbnail-warmup` and `sizes`. The memory limit needs a version after 0.32.0. At 128 MB the
bundled `questions` job timed out in all five trials.

At 256 MB on x86_64 the development build has four trials of each job. One trial of each is
left out with its times and memory, because the six calls did not stay in one new environment.
In most of them the output was that of the `compare` job, whose environment still answered.
The runner now waits for the new environment.

Run `node benchmark/aws-lambda/summary.ts RESULT.json COMMIT` with the measured development
commit to refresh [the public data](../../docs-astro/src/data/lambda-results.json).
Each build records the number of successful trials and the highest memory reading in bytes.
`ms` holds the median, lowest and highest of the warm trial medians, then the median first call.
Only successful trials contribute times. Check `status` for failures or skipped trials.
