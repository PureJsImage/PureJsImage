# Texts for outreach

These are drafts, and nobody has sent them. The most useful one comes first. Read the page of the host again
before you use a text. We read all pages on 2026-12-24.

Agents do not find PureJsImage on their own. In our
[last experiment](../docs/architecture/image-programs-evidence.md#do-agents-find-the-package-with-web-access) they could
install any package and use the web, and none of 60 attempts found it. When it was installed, 12 of 40 attempts ran it,
and 39 of 40 with one line in the notes. The answers were as good without it: 59 of 60 were right. So do not claim better
answers. Lead with these facts:

- **PDF pages.** `npx purejsimage view paper.pdf --page 1` draws a page. It needs no poppler and no native file.
- **One small picture of the place where a value stands.** A page of our
  [sample report](../docs-astro/public/demo-data/app/pdf/sample.pdf) costs a Claude model about 1,496 tokens. One table row,
  drawn at twice the size, costs about 165. Both numbers are estimates of the command:
  `npx purejsimage view sample.pdf --page 2 --zoom 95,280,770,40`.
- **TIFF and scientific files.** The same package reads TIFF stacks, DICOM, FITS, GeoTIFF and microscopy files, with
  their stored values.

It is one npm package with an MIT license, no dependencies and no install scripts.
The files in version 0.34.0 total 25.15 MiB unpacked.

## 1. Skill directories of Claude and OpenAI

- **Where:** the submission forms of the two directories. The texts are in
  [PureJsImage/skills](https://github.com/PureJsImage/skills).
- **First:** nothing here. Follow the steps in that repository.
- **Who:** the release manager, with his own accounts.

## 2. AI SDK tools registry

- **Where:** a pull request to [vercel/ai](https://github.com/vercel/ai/blob/main/contributing/add-new-tool-to-registry.md)
  that adds an entry to `content/tools-registry/registry.ts`.
- **First:** `@purejsimage/ai-sdk` is on npm, its guide is on our website, and the example ran once with a real model.
- **Text:** the entry and the pull request are in [ai-sdk-registry.md](requests/ai-sdk-registry.md).
- **Who:** the release manager.

## 3. Vercel Sandbox: the `universal` image

- **Where:** a pull request to [vercel/sandbox](https://github.com/vercel/sandbox/tree/main/images). Their page invites
  changes there. The image comes with five coding agents and with no tool for pictures or PDF files.
- **First:** a green run of [sandboxes.yml](../.github/workflows/sandboxes.yml), and one real sandbox from
  [our Dockerfile](vercel/Dockerfile).
- **Who:** someone with a Vercel account.

> **Add purejsimage to the universal image**
>
> The image has coding agents and no tool that shows them a PDF page or a TIFF file. `purejsimage` is one npm package
> without dependencies or install scripts. `purejsimage view paper.pdf --page 1` draws a page, and `--zoom` draws one
> table row at a larger size, so the agent does not need the whole page. It also reads TIFF, DICOM, FITS and GeoTIFF.
> It works without a network. The files in version 0.34.0 total 25.15 MiB unpacked.
> This Dockerfile adds it to your image today: (link)

## 4. Dev Containers: list of community Features

- **Where:** a pull request to the
  [list of collections](https://github.com/devcontainers/devcontainers.github.io/blob/gh-pages/_data/collection-index.yml).
- **First:** [our Feature](dev-container/purejsimage/) is in a public container registry, in a repository with the layout
  of the [Feature template](https://github.com/devcontainers/feature-starter), and `devcontainer features test` passes.
- **Who:** the release manager, because this publishes a package.

> **Add the PureJsImage Feature**
>
> This adds a collection with one Feature, `purejsimage`. It installs a command that draws PDF pages and reads TIFF and
> scientific files without native packages. The version is fixed and its SHA-512 hash is checked. No package script
> runs. It needs Node.js 22 or newer and installs after the `node` Feature.

## 5. LangChain JS and Google ADK

Nothing to send. Their lists need a package for the framework, and we have none.

## Not worth a request now

Anthropic's code execution tool, E2B and Daytona have Pillow and OpenCV already, and the GitHub runner images want
proof of wide use. For these hosts, and for Codex cloud, people can use [our files](../docs/offline-install.md#files-for-each-host).
