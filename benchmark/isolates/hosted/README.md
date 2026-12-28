# Check the same thumbnail on hosted Workers

Hosted `direct`, `agent` and `binding` are **untested**. Get separate approval before
you run this checklist. [Dynamic Workers require a paid plan](https://developers.cloudflare.com/dynamic-workers/pricing/).
Use a private test project, a spending cap and a bounded number of calls. Give the operator
access to only the test services and their logs. Disable public routes, preview URLs and
workers.dev. Allow only a private test client through a service binding. The example accepts
code. Never expose it to public uploads or forward arbitrary input.

## Limits to check again before a run

| Scope | Limit | Provider page and date checked |
| --- | --- | --- |
| HTTP CPU per invocation | Free 10 ms. Paid defaults to 30 s and can reach 300 s. Check the deployed version. | [Workers CPU](https://developers.cloudflare.com/workers/platform/limits/#cpu-time), 2026-12-28 |
| Memory per isolate, shared by overlapping requests | 128 MB | [Workers memory](https://developers.cloudflare.com/workers/platform/limits/#memory), 2026-12-28 |
| Worker upload, uncompressed | 64 MiB | [Worker size](https://developers.cloudflare.com/workers/platform/limits/#worker-size), 2026-12-28 |
| Distinct Dynamic Workers in flight in one Worker request | 4. Repeated calls to the same Dynamic Worker count once. | [Dynamic Worker limits](https://developers.cloudflare.com/dynamic-workers/platform/limits/), 2026-12-28 |

The [example host](../../../examples/cloudflare-dynamic-worker/worker.ts) asks for
`cpuMs: 3000` and `subRequests: 4` on the guest. These are experiment settings.
[Custom limits](https://developers.cloudflare.com/dynamic-workers/usage/limits/) can lower
the plan limits. Record the actual host and guest settings separately.

## Prepare locally

Start with the [offline folder](../../../sandboxes/README.md) and its trusted
`expected.json`. Use `thumbnail` in all three modes. Record the input, job and package hashes
and version. Use the same compatibility date as the example. These commands only build files.
From the repository root set `kit` to the folder and create a fresh directory.

```sh
kit="$TMPDIR/offline"
work=$(mktemp -d "$TMPDIR/workers.XXXXXXXX")
cp "$kit/thumbnail.mjs" "$work/image.js"
cp examples/cloudflare-dynamic-worker/worker.ts "$work/host.ts"
esbuild="$PWD/node_modules/.bin/esbuild"
cd "$work"
```

Save this as `direct.ts` in that directory. The body is the JPEG alone.

```ts
import { run } from './image.js'

export default {
  async fetch(request: Request) {
    const { answer, pictures } = await run(new Uint8Array(await request.arrayBuffer()))
    return Response.json({
      answer,
      pictures: pictures.map((bytes: Uint8Array) => {
        let text = ''
        for (let i = 0; i < bytes.length; i += 8192)
          text += String.fromCharCode(...bytes.subarray(i, i + 8192))
        return btoa(text)
      }),
    })
  },
}
```

Build the two loader variants with the same module layout as [the local example](../../../examples/cloudflare-dynamic-worker/local.ts).
The agent imports the job inside the guest. The binding keeps the image and job on the host.

```sh
"$esbuild" direct.ts --bundle --format=esm --outfile=direct.mjs
cp image.js library.txt
printf 'export function run() {}\n' > empty.ts
"$esbuild" host.ts --bundle --format=esm --external:cloudflare:workers \
  --alias:job=./empty.ts --loader:.txt=text --outfile=agent.mjs
: > library.txt
"$esbuild" host.ts --bundle --format=esm --external:cloudflare:workers \
  --alias:job=./image.js --loader:.txt=text --outfile=binding.mjs
sha256sum direct.mjs agent.mjs binding.mjs
```

## Optional hosted run

1. Deploy each module separately with bundling off. Give only the two loaders a
   [worker_loaders binding](https://developers.cloudflare.com/dynamic-workers/getting-started/)
   named `LOADER`. Keep `globalOutbound: null` and give guests no other services.
   Set `SESSION` to a fixed unique value per build and mode to reuse the loaded code.
   Leave it unset for a separate fresh-load trial. Record deployment errors separately.
2. Enable invocation logs. For guest outcomes, follow the [Tail Worker example](https://developers.cloudflare.com/dynamic-workers/usage/observability/)
   in a private copy of `host.ts` before bundling. Attach `tails` to the loader config.
   Tag traces by session and request ID. Keep only timing, outcome and identifiers.
   Save the hashes of the instrumented modules. Host logs alone can miss guest exceptions.
3. From the private client POST `geyser.jpg` to `direct`. For `agent`, prepend the UTF-8 bytes
   of `import {run} from './image.js'; export default file => run(file)`. For `binding`,
   prepend `export default tools => tools.run()`. For both set `Agent-Bytes` to the prefix
   byte count and send a fixed-length byte array so Content-Length covers the whole body.
   Use only these fixed requests. Follow [the local request builder](../../../examples/cloudflare-dynamic-worker/local.ts).
4. Send a first request and a second serial request. Then start groups of 2 and 4 together.
   Wait for every response body with `Promise.allSettled` before the next group. Repeat three
   times. Give each call its own ID. Record start and finish, actual concurrent calls and
   region. Confirm overlap in traces. For same-isolate evidence log an isolate ID and an
   in-flight counter at entry and decrement in `finally`. Client overlap alone cannot prove
   the same isolate handled both calls. Separate Worker requests each get their own limit.
5. Check every response. Require success, JSON answer `image/jpeg` and one base64 picture.
   Decode the picture to bytes and use [verify('thumbnail', result)](../check.mts) on the client.
   Keep one [matrix row](../result.ts) per request with `location: 'deployed'`, mode, trial,
   group size, provider version, CPU ms and outcome, elapsed ms, status and digest. Keep
   host and guest counters separate. Missing counters stay null with a reason in `unavailable`.
   Keep a failed response even when another call in the group succeeds.
6. Check [provider outcomes](https://developers.cloudflare.com/workers/platform/limits/#cpu-time).
   Record `exceededCpu` and `exceededMemory` separately. Both can return 1102. The loader can
   also return 422 after a guest error. Leave the cause unknown without a trace. Wall time
   cannot tell you CPU time. Keep deployment success separate from a correct answer.
7. Remove the private client, bindings, temporary services, routes, tails and log destinations.
   Verify that no endpoint or test resource remains and review usage.
