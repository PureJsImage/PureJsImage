# Texts for requests to hosts

These are drafts. Nobody has sent them. No host includes PureJsImage today. Send a request only when the
evidence listed under it exists, and check the page of the host again first. The pages were read on
2026-12-24.

Every request needs these three things first:

- A green run of [sandboxes.yml](../.github/workflows/sandboxes.yml). It has not run so far.
- A run on the host itself, with the files in this folder.
- A new agent experiment with the release on npm. The
  [last one](../docs/architecture/image-programs-evidence.md#20-new-tasks-find-compare-and-read-pictures) does not
  make the case for a default image. 38 of 40 answers were right with the common tools and 40 of 40 with the package
  installed, which is too close to call. Only 12 of 40 attempts ran the installed package without a line in the notes.
  Agents that could install any npm package never chose it.

Facts for all requests, measured on 2026-12-24 with the release that `install.sh` pins:

- MIT license, no dependencies, no install scripts, no native addons. Node.js 22 or newer.
- 6.0 MB download, 23.0 MB installed in 3,493 files.
- The command starts in 0.04 to 0.10 s with 56 MB of memory. A PDF page becomes a picture in 0.9 s with 160 MB.
- It works without a network.

## Dev Containers: list of community Features

Where: a pull request to the
[list of collections](https://github.com/devcontainers/devcontainers.github.io/blob/gh-pages/_data/collection-index.yml).

> **Add the PureJsImage Feature**
>
> This adds a collection with one Feature, `purejsimage`. It installs a command and a library that inspect, convert
> and measure images, PDF pages and scientific files. The version is fixed and its SHA-512 hash is checked. No
> package script runs. It needs Node.js 22 or newer and installs after the `node` Feature.

Missing: the Feature must be in a public container registry, which needs a decision of the release manager. A test
with `devcontainer features test` on Debian and Ubuntu images. A folder with the layout of the
[Feature template](https://github.com/devcontainers/feature-starter).

## GitHub: runner images

Where: an issue in [actions/runner-images](https://github.com/actions/runner-images), with their form for a new tool.

> **Add purejsimage to the Ubuntu images**
>
> purejsimage is a command for coding agents and scripts that inspects, converts and measures images, PDF pages and
> scientific files. It is one npm package without dependencies. It adds 23 MB and no service, prints JSON, and works
> after the network is off. A setup step can install it today, which takes about 5 s for each job.

Missing: numbers for how many jobs would use it. They approve a tool in an issue before they accept a pull request. A
setup step already solves this for one repository, so this request has little chance before there is real use.

## OpenAI: codex-universal

Where: an issue in [openai/codex-universal](https://github.com/openai/codex-universal), the reference image for Codex
cloud environments.

> **Add purejsimage for work with images and PDF files**
>
> The agent has no internet access by default, so a tool must be in the image or in the setup script. purejsimage
> lets the agent look at a PDF page, read values from a TIFF or convert a photo with one command. It needs Node.js 22,
> which is the default in this image. It adds 23 MB. Here is a setup script that does the same today: (link)

Missing: a run in a real Codex environment. A test of the image itself, which is 10.9 GB to download. Results that
show better answers of Codex with the command than without it. The page of the host calls this product
"Codex Cloud (Legacy)", so first check which image new environments use.

## E2B: default template

Where: an issue in [e2b-dev/E2B](https://github.com/e2b-dev/E2B).

> **Node.js 22 in the base template**
>
> The base image has Node.js 20.9.0. Our package purejsimage needs Node.js 22 or newer. Could the base image move to
> Node.js 22 or 24? We use a template that starts from the Node.js 22 image until then: (link)

Missing: a template that was built on E2B, with its build time and start time. Ask for the newer Node.js only. A
request to add the package makes sense after that.

## Daytona: default snapshots

Where: an issue in [daytonaio/daytona](https://github.com/daytonaio/daytona).

> **Add purejsimage to the default sandbox image**
>
> The image has Node.js 24. purejsimage gives agents that write JavaScript one package for photos, PDF pages, TIFF
> stacks and DICOM files. It adds 23 MB to an image of 7.7 GB and has no dependencies.

Missing: a snapshot that was built on Daytona, and a comparison with the Pillow and OpenCV packages that their page
lists for the default snapshots. The list of packages on their page has other versions than
`daytonaio/sandbox:0.11.0`, so first ask which image the default snapshots use.

## Anthropic: Claude Code on the web

Where: the feedback command of Claude Code, or an issue in
[anthropics/claude-code](https://github.com/anthropics/claude-code).

> **Add purejsimage to the cloud image**
>
> A setup script can install purejsimage today: (link). It takes about 5 s and the result is cached. In the
> image, the command would be there in every session, to crop a PDF page, open a TIFF plane or read a value of a
> scientific image. It adds 23 MB, has no dependencies and needs no network.

Missing: a run of the setup script in a real session, and results that show better answers with the command.

## Vercel AI SDK: tools registry

Where: a pull request to `vercel/ai`. The entry, the text and what is missing are in
[ai-sdk-registry.md](requests/ai-sdk-registry.md). It needs `@purejsimage/ai-sdk` on npm. The three things at the top
of this page do not apply, because the entry lists a package and puts nothing into an image.
