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
first. A run with three trials stayed under one US dollar for us.

```sh
AWS_PROFILE=your-profile node benchmark/aws-lambda/hosted.ts \
  "$TMPDIR/baseline.tgz" "$TMPDIR/$pack" \
  benchmark/corpus/files/rgba-gradient-4000x3000.png "$TMPDIR/hosted" 3
node benchmark/isolates/matrix.mts --report "$TMPDIR/hosted/result.json"
```

It makes one private bucket and one [stack](hosted-stack.ts) with a role, twelve functions and
their log groups. All names start with `pji-lambda-bench-`. Each version gets functions with
128, 256, 512, 1024 and 1769 MB on x86_64 and 512 MB on arm64. No function has a public URL.
The role can read the inputs, write outputs and write its own logs. The runner calls each
function one call at a time and stops a call after two minutes.

Each trial changes a setting of the function, so that Lambda starts a new environment. It then
calls the function twice. The [handler](hosted-handler.ts) reads the input from the bucket, runs
the job and saves the picture. The runner downloads that picture and applies the same check as
the local run. It also checks that both calls ran in the same environment.

At the end, and after an error, the runner deletes everything it made. If the runner itself is
stopped, use the command it printed at the start:

```sh
AWS_PROFILE=your-profile node benchmark/aws-lambda/hosted.ts --cleanup pji-lambda-bench-NAME
```

## Read a hosted result

- `timing` has the compute times without the bucket. `loadMs` is the import of the job.
- `measurements` has the values that Lambda reports for each call: `InitMs`, `DurationMs`,
  `BilledMs` and `MaxMemoryBytes`. Duration includes reading and writing the bucket.
- Lambda reports the highest memory use of the environment, so the second value covers both calls.
- Lambda gives a function less CPU below 1769 MB. Times at different sizes are not comparable
  with one CPU on a desktop computer.
- A function that runs out of memory stays in the table as `killed` or `failed`.

The older [stack](stack.ts) and [runner](run.ts) cover other jobs. They import source code and
have no PDF job, so do not use them to compare two packages.
