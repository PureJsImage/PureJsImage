# Developing PureJsImage integrations

Each package in [packages/](../packages/) solves a task in an existing
application. The root package keeps its own source, version, build and exports.

For an agent sandbox, [run one job in a V8 isolate](isolates.md) or keep the file in a Cloudflare Worker and give the agent a binding.

## Implementation checklist

- [x] Check the package names on npm, keep core at 0.24.0 and create npm workspaces.
- [x] Build and typecheck each package against public PureJsImage imports.
- [x] Exercise WebP reads and writes with Jimp 1 and 2.
- [x] Exercise raw HTTP requests and in-memory Multer uploads in Express.
- [x] Check the bytes received by Uppy and run a browser worker.
- [x] Run Node-RED flows, including the Catch path, and check the editor.
- [x] Check webpack cache hits and asset hashes after changing JPEG settings.
- [x] Check Vite's output bytes, imports, HTML, CSS and manifest URLs.
- [x] Build an Astro app and serve two local JPEGs with native addons disabled.
- [x] Pack and install each workspace outside the checkout with registry and local core.
- [x] Check the website, adoption plan, release procedure and [ranked roadmap](integration-roadmap.md).
- [x] Verify affected CI selection, package metrics, browser checks and the fast suite locally.

Publication, tags, registry listings and deployments require separate approval.

## Build plugins and Astro

The [webpack](../packages/webpack/) and [Vite](../packages/vite/) plugins both
compile [the JPEG size check](../packages/shared/jpeg-budget.ts) into their
own tarballs. It uses the public core API. Keep the limits and metadata
rules in that file so the two hosts agree. When the encoder changes, check
the Astro service’s cache version.

The [Astro service](../packages/astro/) uses local imports. Its consumer test
prerenders a static page, then starts the built server with native addons
disabled. Keep the Node adapter in development dependencies for this test.

On December 15, 2026, 55 workspace tests passed on Node.js 26.15.0.
All 16 clean installs passed with npm and local core 0.24.0. These include
both Jimp majors and the three new hosts below. The sizes are for the
verified `0.1.0` tarballs, before installing dependencies.

| Package | Tested host | Workspace tests | Tarball bytes | Installed bytes |
| --- | --- | ---: | ---: | ---: |
| [webpack](../packages/webpack/) | webpack 5.113.0 | 6 | 5,464 | 13,422 |
| [Vite](../packages/vite/) | Vite 8.3.8 and 8.4.4 | 5 | 5,415 | 13,532 |
| [Astro](../packages/astro/) | Astro 7.5.1 and @astrojs/node 11.2.0 | 3 | 5,476 | 13,952 |

The README examples used the same 231,879-byte sample JPEG. Both build
plugins produced a 146,786-byte JPEG at 1400 × 864. Chrome decoded the
Astro thumbnails at 160 × 99 and 320 × 197.

## Tools for agents

[Pi](../packages/pi/) and the [Vercel AI SDK](../packages/ai-sdk/) get one tool, `purejsimage_look`.
[just-bash](../packages/just-bash/) gets [a command](#the-command-for-just-bash) instead. The first two packages compile the same files into their tarballs, [look.ts](../packages/shared/look.ts) and the
`look-*.ts` files next to it. Change what the model sees there, so that both hosts agree.

| File in `packages/shared/` | What it does |
| --- | --- |
| `look-request.ts` | Name, description and JSON schema of the tool. Checks the arguments of a call |
| `look.ts` | Runs a call: time limit, cancelling, one call at a time, choice of a plane |
| `look-pdf.ts`, `look-words.ts` | Pages of a PDF, and the search for words |
| `look-text.ts`, `look-size.ts` | The text of an answer, under 4 kB, and the size of the picture |
| `look-folder.ts` | Files below the folders that the host allows. Only for Node.js |

There is one tool because each definition is sent with every request. The definition has 1,238 bytes with
Anthropic. In Pi it adds 1,601 bytes with its lines in the system prompt. That is about 310 and 400 tokens at
four bytes for a token. `find` is a field and not a second tool, because its answer is a place to look at.
There is no tool that writes a file. Pi can run `npx purejsimage convert`, and a tool that only reads is
safer in an app.

The hosts were measured on December 24, 2026 with PureJsImage 0.30.0 from npm and with local core.

| Package | Tested host | Workspace tests | Tarball bytes | Installed bytes |
| --- | --- | ---: | ---: | ---: |
| [Pi](../packages/pi/) | Pi 1.11.0 | 2 | 22,330 | 68,986 |
| [AI SDK](../packages/ai-sdk/) | AI SDK 7.1.20, and 7.0.0 by hand | 15 | 23,546 | 74,368 |

The Pi test installs the package with `pi install` in an empty home and starts the real program with
`PI_OFFLINE=1`. A server in the test takes the place of the model. The test reads the first request and looks for
the tool in it, answers with a call, and looks for the picture in the next request. It also passed in a
network namespace without any connection. No test uses an account or a key.

The AI SDK test uses `MockLanguageModelV4` from `ai/test`. Its Chrome test runs the
[reference app](../packages/ai-sdk/examples/ask-pdf.ts) and calls the tool inside of the page. The entry
`@purejsimage/ai-sdk` must not reach a Node.js module. The check script bundles it for browsers and fails
when it does.

The declarations of both hosts need types that the hosts do not install. The check compiles these two
consumers with `skipLibCheck`.

Pi asks packages to list it as a peer with the range `*`. The peer is optional, so that npm does not
install a second copy of Pi.

### The command for just-bash

[@purejsimage/just-bash](../packages/just-bash/) hands the files of the shell to `runCommand` from `purejsimage/command`. That
export and the command line of the core run the same code in `src/view/command.ts`, `src/convert/command.ts`,
`src/cite/command.ts` and `src/cli/page.ts`, so flags, answers and exit codes agree. `src/cli/node-host.ts` opens files of the computer, and
`src/command/host.ts` opens files that a shell gives. A new flag in one of these commands reaches the package with the next core.
A new command needs a line in `src/command/help.ts`.

For a new file, `runCommand` passes `{ exclusive: true }` to `CommandFiles.write` as the third argument.
Create and write the file in one operation if possible. In Node, use `writeFile(path, data, { flag: 'wx' })`.
An older host that ignores the option can replace a file created after its last check.
With `createExclusive`, just-bash reserves the name first. Writing the bytes takes a second call.
A failed write can leave an empty file. Use a private folder if another writer could remove or replace the
entry between calls. A file system without `createExclusive` has only the earlier check.
With core 0.31.0, just-bash checks the arguments for `--overwrite`.
Pi and the AI SDK only read files.

`purejsimage/command` needs core 0.31.0 or newer. If a package needs a core that npm does not have yet, add an entry such as
`packages/just-bash/node_modules/purejsimage` with `"resolved": ""` and `"link": true` to `package-lock.json`. It links the package to the
core of this repository, and the check runs only the local core and says so. When npm has the version, remove the entry and run
`npm install`.

Measured on December 24, 2026 with just-bash 3.6.5 and local core, while other programs used the computer (middle of three runs):

| What | Result |
| --- | --- |
| Tarball and installed size | 6,715 and 16,483 bytes |
| Workspace tests | 15 |
| `inspect` of a 24-megapixel JPEG, first command of a process | 75 ms after 95 ms for the imports |
| `view` of this JPEG | 1.8 s, and 1.0 s without the protection of `Math` |
| `view` of page 1 of a paper as PDF, 0.9 MB | 1.6 s, and 188 MB at most. `ls` alone needs 105 MB |
| Browser, first load with `just-bash/browser` | 379 kB gzipped, and 1 kB of it is this package |
| Browser, first command | 52 kB for `--help`, 253 kB for a JPEG, 324 kB for a PDF page |

The Chrome test leaves `node:zlib` out of the bundle, because `just-bash/browser` imports it for its `gzip` command.

## Packages for one format

[PDF](../packages/pdf/), [TIFF](../packages/tiff/), [PSD](../packages/psd/) and [DICOM](../packages/dicom/) are
for people who search npm for one job, such as "pdf to png". They have no host. All four have the same shape:

```js
const file = await openPdf(input, options) // openTiff, openPsd, openDicom
file.pages // images, layers, frames
const { bytes, width, height, mimeType, notes } = await file.toImage(1, options)
file.close()
```

`pdfToImages`, `tiffToImages` and `dicomToImages` give one picture after another. `psdToImage` gives the finished
picture. Pages of a PDF start at 1. Images, layers and frames start at 0, as in the core.

They contain no codec. [format-file.ts](../packages/shared/format-file.ts) has what they share: the kinds of
input, the options of `convert` that make sense for one picture, the notes, `close()`, and the error for a file of
another format, which names the package to use. Take option names from the core, and leave out a function that would
only rename one of the core. The TIFF and DICOM packages have a second entry for Node.js, because their
readers take a source and not a path.

The DICOM package copies only named technical tags. Never return the name, birth date or ID of a patient or the
UID of a study, also not in an error. A test looks for them in every answer.

Sizes and tests are from December 24, 2026 with Node.js 26.15.1. The last column is the compressed JavaScript that
Chrome loads until the first picture is there.

| Package | Workspace tests | Tarball bytes | Installed bytes | Browser, gzip |
| --- | ---: | ---: | ---: | ---: |
| [PDF](../packages/pdf/) | 12 | 10,018 | 28,886 | 336 kB |
| [TIFF](../packages/tiff/) | 10 | 8,804 | 25,297 | 336 kB |
| [PSD](../packages/psd/) | 9 | 7,455 | 20,588 | 158 kB |
| [DICOM](../packages/dicom/) | 14 | 10,804 | 32,840 | 345 kB |

The tests compare pixels with the core and with Poppler, tifffile, ImageMagick and pydicom. One test for each package
runs in Chrome. The scripts that made the TIFF and DICOM test files are next to them.

## First release verification

On December 15, 2026, all ten clean projects passed strict declaration
checks and host tests on Node.js 26.15.0. Each host version below ran once
with npm's `purejsimage@0.24.0` and once with a locally packed 0.24.0.
The sizes below are for `0.1.0`. Recheck them for each release.
The JavaScript consumer tests also passed on the minimum Node.js versions,
22.0.0 for Express, Jimp 2 and Uppy, and 22.9.0 for Node-RED. All five
tarballs, including core, matched the SHA-512 digests from npm's dry runs.

| Package | Tested host | Workspace tests | Tarball bytes | Installed bytes |
| --- | --- | ---: | ---: | ---: |
| [Jimp WebP](../packages/jimp-webp/) | Jimp and @jimp/core 1.7.0 and 2.3.1 | 9 | 5,085 | 12,495 |
| [Express](../packages/express/) | Express 5.3.0 with Multer 2.5.0 in the workspace | 12 | 8,639 | 24,999 |
| [Uppy](../packages/uppy/) | @uppy/core 6.4.0 | 18 | 7,733 | 21,037 |
| [Node-RED](../packages/node-red/) | Node-RED 5.0.10 | 2 | 8,713 | 29,397 |

We also checked the installation commands in fresh JavaScript projects on
Node.js 22.21.1, 24.22.1 and 26.15.0, substituting the local tarballs for
the package names. Express returned a 1400 × 864 WebP from the
sample JPEG. Jimp resized it to 640 × 395. Uppy sent 224,378 bytes from a
231,879-byte original. At quality 90 the same file grew to 318,616 bytes,
so the default now starts at 75. A highly compressed original can still grow.

The Uppy browser example totaled 280,178 bytes of minified JavaScript
and 105,815 bytes gzipped. Both core builds gave the same sizes.
Chrome, Firefox and WebKit sent an upright JPEG under 20,000 bytes and
made no second POST when the limit dropped to one byte. A separate
Node-RED host loaded the package from a clean user directory. The
[sample flow](../packages/node-red/examples/photo.json) reduced a 231,879-byte
JPEG to 87,677 bytes at 640 × 395. This flow ships so users can open it in
**Import → Examples**. The image, test code and development examples stay
outside the tarballs.

`npm run check` passed 5,678 tests with three skipped, including the CI
selection tests. The site passed 30 discovery checks in three browsers.
The package size check passed with both a full install and a core-only
install. All 239 slow tests passed. Release fuzzing used seed 1592598566
and 512 mutations for each of 14 pixel decoders. It produced no crash files.
Verify hosted CI for each release commit.

## Test a local package

Use Node.js 26 from `.nvmrc`, npm and Chrome. Run these commands from the
repository root. The full check needs access to the npm registry.

```sh
npm ci
npm run integrations:check
npm run check
```

For a quick edit, run `npm run build -w @purejsimage/express` followed by
`npm test -w @purejsimage/express`. Change the workspace name for another
package. Tests import the built package. Build again after changing its source.

To try the current code in another app, run `npm run build` and then
`npm run integrations:pack` from the repository root. In the app, use the README installation command
and replace the scoped package name with the absolute path to its tarball
in `.tmp/integrations/`. For Node-RED, install the tarball in the Node-RED
user directory and restart the host.

For example, in a Vite app, replace `/path/to/PureJsImage` with the checkout path.

```sh
npm install -D vite /path/to/PureJsImage/.tmp/integrations/purejsimage-vite-0.1.0.tgz
```

| Command | What it checks |
| --- | --- |
| `npm run integrations:build` | Build all workspaces from strict TypeScript, including declarations and the Node-RED editor. |
| `npm run integrations:typecheck` | Check source, tests and examples after building. |
| `npm run integrations:test` | Run the real hosts. Chrome runs the Uppy worker, the Node-RED editor, the AI SDK example and the four format packages. |
| `npm run integrations:pack` | Rebuild integrations, pack them in `.tmp/integrations/` and check the exact file lists. |
| `npm run integrations:check` | Build core, run all four commands, pack local core and check fresh consumers. |

The [consumer check](../scripts/integrations.ts) copies each workspace's
`test/consumer.ts` to a fresh directory outside the repository. In the first
install, npm must resolve core from the integration's dependencies. In the
second, npm must resolve the exact local tarball, verified by SHA-512. Each
consumer compiles against the published declarations and runs a real host.
The Uppy example also builds in browser mode with a separate worker. Its
reported totals include Uppy, the worker, shared chunks and the lazy fallback.
The installed package size is the sum of unpacked file bytes before dependencies.

## Add a workspace

Start from the closest package under `packages/`. Use a unique npm name and
check it with `npm view`. A 404 does not reserve a name. Keep new workspaces at `0.0.0-dev.0`
until Aaron chooses each initial version. Include the MIT license, independent
changelog, host versions, public exports, types, repository directory, keywords,
file allowlist and links in each package. Register the new manifest, packed
files and consumer matrix in the check script. The site uses each README for
the package page. Update the site index and search entries together.

Keep integration logic in its own workspace. The common TypeScript config
omits root source aliases so missing exports fail during the build. Use public
core imports only. The integration's single runtime dependency is
`purejsimage`. List the host as a peer and install an exact development
version for tests. Node-RED can be installed globally, so its peer is optional.
The host and parser fixtures exercise real plugin loading, HTTP handling,
multipart parsing and upload retries that the core suite cannot simulate.
Keep those dependencies out of core and follow the [dependency policy](../CONTRIBUTING.md#dependencies)
before adding external packages.

### Core compatibility

Every package accepts `>=0.24.0 <1.0.0`, or a later minimum when it needs one. A caret range such as `^0.30.0`
stops before the next minor of a 0.x version. Core has released only minors,
so each release locked the integrations out until they got a new version too.
The open range lets npm keep one copy of core without a new integration release.

The cost is that a breaking core release reaches the published integrations
at once, except where a lockfile holds the old version. So test first:

- CI runs `npm run integrations:check` when a pull request changes core code
  that they use. It installs each one with the local core and runs its host.
  Run it before every core release too.
- If it fails, fix core so that the old call keeps working. Changing only the
  integration does not help people who have its published version.
- The registry check fails when an integration does not get the newest core
  from npm.

A new version of the core is no reason to release an integration. `npm run release:status` packs them, compares
each one with npm, and says which are new, changed or have nothing to do.

Raise the minimum only when an integration needs an API or fix that earlier
versions lack, and record any dropped versions. Test the oldest version after
changing which core API an integration calls. Set a new upper limit when core
reaches 1.0.

The Vite plugin puts the core version in its filename hash. Astro cannot read
it in a bundled server, so raise the default `cacheVersion` when the JPEG
output changes.

On December 24, 2026, the consumer tests of all seven packages passed with
0.24.0, 0.25.0, 0.26.0, 0.27.0, 0.28.0, 0.29.0 and 0.30.0 from npm.
From 0.29.0 on, `metadata()` reports one frame for a JPEG with a second
picture. Express and Node-RED still refuse these files. The Node-RED message
is now "Multi-picture JPEG files are unsupported".

## Release one package

Only Aaron Decker (`a-r-d`) publishes. Obtain separate approval for the
package, version and each external action. Follow the
[release skill](../.agents/skills/release-purejsimage/SKILL.md) for repository
checks and authorization. Never publish the development version.

1. Review the diff, registry versions and existing tags. Choose the integration
   version independently of core. Use a patch for a compatible fix and a minor
   for new functionality. Before 1.0, document breaking changes in a new minor.
   From 1.0, use a major for breaking changes, including dropped host support.
2. Update only the chosen workspace's version and its entry in the root lockfile.
   Move completed changelog items under a dated heading and start a fresh
   Unreleased section. Update its README and installation examples for the
   candidate. Check that each install command matches the package name.
3. Run the checks above from a clean install. Include the release skill's
   full suite, fuzz, browser and dry-run gates. Check minimum runtimes and the
   supported host and core versions. Inspect `npm pack --dry-run --json
   -w @purejsimage/express` for an Express candidate. Confirm only intended
   files ship and review the compressed and installed sizes. Record the SHA-512
   of the exact verified tarball, version, commit and checks.
4. Follow the approved release process on synchronized main and verify hosted
   checks on that commit. Use package-specific tags such as
   `@purejsimage/express@<version>` only when authorized. Core tags stay
   separate.
5. Aaron starts the [Release workflow](../.github/workflows/release.yml) on
   GitHub. It packs the core and each integration that npm does not have in
   this version, prints their SHA-512, and stages them. Nothing is public yet.
   Compare the hashes with the verified tarballs, then Aaron approves them on
   npmjs.com under Staged Packages. The next section has the setup and the
   first release of a new package. See
   [staged publishing](https://docs.npmjs.com/staged-publishing/).
6. Compare `npm view @purejsimage/express@<version> version dist.integrity repository dependencies peerDependencies engines`
   with the recorded artifact and manifest. Verify public access, dist-tag,
   publication time and provenance. Install that exact registry version in a
   fresh project. Run the README and consumer checks again. Verify any
   authorized tag and release against the same commit. If anything differs,
   stop and reconcile the published state before further changes.
7. Set `published` to `true` for the verified package in the
   [site data](../docs-astro/src/data/integrations.ts) to enable its npm link.
   Update the adoption log. Submit directory entries only with separate
   approval. See the [Jimp listing steps](../packages/jimp-webp/COMMUNITY.md)
   and [Node-RED Flow Library steps](../packages/node-red/LISTING.md).

### Set up staged releases

npm accepts a workflow only for a package that exists. So a new package is staged once from Aaron's computer, after
`npm login`:

```sh
npm run release:stage
```

This stages everything that `npm run release:status` lists, also the core. It asks for no one-time password. The approval on
npmjs.com does.

If npm refuses a package, the command and the workflow still stage the others, list the refused ones at the end and fail.
Then fix the reason and run the same command again: it leaves out versions that are approved, and npm refuses those that still
wait, which changes nothing.

Then allow the workflow for each package that does not have it yet. `npm trust` asks for the second factor once
and can skip it for five minutes:

```sh
for name in purejsimage @purejsimage/{ai-sdk,astro,dicom,express,jimp-webp,just-bash,node-red,pdf,pi,psd,tiff,uppy,vite,webpack}; do
  npm trust github "$name" --file release.yml --repo PureJsImage/PureJsImage --env npm --allow-stage-publish --yes
  sleep 2
done
```

The workflow can stage a version. It cannot publish one, and it runs only on main, only for Aaron, and only when CI passed on
that commit. The job that talks to npm installs nothing and runs no code of this repository.

Start with Jimp because it adds a single format to an existing workflow.
Next try Express with a real upload service. Follow with Uppy after checking
the application's bundler and retry behavior. Finish with Node-RED after
testing installation in a fresh Node-RED user directory. Check palette
discovery after its listing is public.
