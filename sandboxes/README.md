# Run a thumbnail offline

Prepare one folder from a trusted local package. Run this from a built checkout with Node.js 26.
Use `npm run build` first if needed. Keep the new folder outside the checkout.

```sh
node sandboxes/prepare.ts "$TMPDIR/offline"
```

This runs `npm pack` on the staged build. To use the same trusted tarball as the
[local Lambda check](../benchmark/aws-lambda/README.md), append its path as the second argument.
The folder contains
`package.tgz`, `install.sh`, the bundled `thumbnail.mjs`, `geyser.jpg`, `expected.json` and
`run.mjs`. Keep a trusted copy of the printed hashes and expected file outside the sandbox.
The [matrix preparation code](../benchmark/isolates/prepare.mts) verifies that the job
uses the chosen archive and has no imports left.

Copy the folder to a writable directory. Only Node.js is needed there. Use Node.js 22.18 or
later in the 22 series, or Node.js 24.2 or newer. Run `node run.mjs` in that folder.
On Linux you can test it in a new network namespace from the original shell.

```sh
unshare -rn node "$TMPDIR/offline/run.mjs"
```

The command checks the archive, runner, job, input and [expected answer](../benchmark/isolates/check.mts).
Check exit code 0, `status: "ok"` and an 800 × 533 `thumbnail.jpg`. The check hashes the JSON
string `"image/jpeg"` followed by the JPEG bytes. Each successful run replaces the JPEG.
Use a new folder so an old file cannot pass for a result after a failure.
The job time excludes loading and checking. Linux process peak RSS includes both.

## Also check the template installer

This separate check needs a shell and npm. Use the integrity printed during preparation.
In an offline shell, from the staged folder, set a private prefix and an empty project directory.
Keep the temporary directory outside projects with their own `node_modules`. Otherwise
`npx` can select a different package from a parent folder.

```sh
export npm_config_offline=true npm_config_prefix="$TMPDIR/prefix"
export PATH="$npm_config_prefix/bin:$PATH"
mkdir "$TMPDIR/consumer"
sh install.sh --prefix "$npm_config_prefix" --tarball package.tgz \
  --integrity "$integrity" --project "$TMPDIR/consumer"
purejsimage --version
```

Check the reported command path, library path and version against the staged package.
With a PDF available, also run `sh /path/to/sandboxes/check.sh "$PWD/geyser.jpg" "$pdf" "$TMPDIR/consumer"`
inside the network namespace. The installer can use the local pack without changing the
release pins. A local install checks only that step of an image build.

## Optional hosted checks for Aaron

Both providers are **untested**. Use a disposable project only after cost approval.
Use the same `thumbnail` job and fresh writable folder in each VM. Use a short lifetime,
no public ports and no project secrets in the guest. Limit the operator to creating, running,
reading and deleting the test resources. Keep control credentials outside the VM.

| Host | Setup and run | Cleanup even on failure |
| --- | --- | --- |
| E2B | Select a Node image as in [the template](e2b/template.ts). Create with [allowInternetAccess set to false](https://docs.e2b.dev/network/internet-access). Copy the six files with `sandbox.files.write`. Run `node run.mjs e2b` with `sandbox.commands.run` in that folder. | Fetch the result and image, then [call sandbox.kill()](https://docs.e2b.dev/quickstart). Delete temporary templates and snapshots. |
| Vercel Sandbox | Select a Node image as in [the Dockerfile](vercel/Dockerfile). Create with [networkPolicy set to deny-all](https://vercel.com/docs/sandbox/concepts/firewall). Use [writeFiles and runCommand](https://vercel.com/docs/sandbox/sdk/javascript) to copy the folder and run `node run.mjs vercel` there. | Fetch the result and image, then call `sandbox.stop()`. Delete any saved sandbox, snapshot or test image. |

- Check `node --version` and the network policy before starting. Record provider, date, region,
  image digest, CPU, RAM, timeout, Node version, package and job hashes. Record image build,
  sandbox start, copy, process start and job time separately. Verify termination.
- Save stdout, exit status and errors. Compare the answer digest and returned JPEG against the
  trusted local result. A template build, a hosted job and an agent solving a task are separate
  outcomes. The mode argument labels a run. Only provider records establish where it ran.
- Record idle and peak **sandbox** memory from provider metrics with units, sample interval and
  time window. Record **process** peak RSS from the row. Neither number measures overhead alone.
  Leave missing measurements null and say why. Keep billing and cleanup records.
