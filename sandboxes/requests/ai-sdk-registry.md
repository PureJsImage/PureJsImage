# AI SDK tools registry

This is a draft. Nobody has sent it. It adds `@purejsimage/ai-sdk` to the list at
https://ai-sdk.dev/resources/tools. The format was checked on 2026-12-24 against
[registry.ts](https://github.com/vercel/ai/blob/main/content/tools-registry/registry.ts) and their
[guide](https://github.com/vercel/ai/blob/main/contributing/add-new-tool-to-registry.md).

## Before you send it

- [ ] The package is on npm, and https://purejsimage.com/integrations/ai-sdk/ is live. Their guide asks for both.
- [ ] Run the example once with a real model through the AI Gateway, with your own key. Look in the answer for the
      page and the value. We have only tested it with a stand-in for the gateway, see below.
- [ ] Read their guide and the end of `registry.ts` again. New entries go last.
- [ ] Sign the commit. They do not merge commits without a signature. An entry needs no changeset, because it
      changes no package.

Only the release manager sends it.

## Entry

Add this at the end of the `tools` array in `content/tools-registry/registry.ts`.

```ts
  {
    slug: 'purejsimage',
    name: 'PureJsImage',
    description:
      'Show a model PDF pages, photos, TIFF, PSD, DICOM, GeoTIFF and microscopy files. One tool finds text in a PDF, shows the place, zooms into details and tells the model what is too small to see. Runs in your process, reads only the folder or files you pass, and needs no API key and no native programs.',
    packageName: '@purejsimage/ai-sdk',
    tags: ['images', 'pdf', 'vision', 'file-system'],
    installCommand: {
      pnpm: 'pnpm add @purejsimage/ai-sdk',
      npm: 'npm install @purejsimage/ai-sdk',
      yarn: 'yarn add @purejsimage/ai-sdk',
      bun: 'bun add @purejsimage/ai-sdk',
    },
    codeExample: `import { generateText, isStepCount } from 'ai';
import { imageTools } from '@purejsimage/ai-sdk/node';

const { text } = await generateText({
  model: 'anthropic/claude-sonnet-5.5',
  tools: imageTools({ folder: './reports' }),
  stopWhen: isStepCount(8),
  prompt: 'What is the output power in report.pdf? Name the page.',
});

console.log(text);`,
    docsUrl: 'https://purejsimage.com/integrations/ai-sdk/',
    websiteUrl: 'https://purejsimage.com',
    npmUrl: 'https://www.npmjs.com/package/@purejsimage/ai-sdk',
  },
```

## Pull request

Title: `feat(tools-registry): add purejsimage`

Branch: `feat/add-tool-purejsimage`

Keep the checklist of their template under this text, and tick only what is true.

> ## Background
>
> The registry has tools for search, code and files. I found none that shows a model a page of a PDF, or an image
> file that its provider does not accept, such as TIFF, PSD or DICOM.
>
> ## Summary
>
> Adds `@purejsimage/ai-sdk` to the tools registry. `imageTools()` returns one tool, `purejsimage_look`. It answers
> with one picture and a short text. The picture goes back through `toModelOutput` as a `file` part.
>
> - Node.js: `@purejsimage/ai-sdk/node` opens files below a folder. Links that lead out of it do not open.
> - Browsers and edge functions: `@purejsimage/ai-sdk` takes files as a `File`, a `Blob` or bytes.
> - MIT license. `ai` 7 is a peer dependency. The only dependency is `purejsimage`, which has none itself.
> - No account and no API key for the tool.
>
> A provider has to accept pictures in tool results. The documentation lists the ones we checked, and has an option
> for text only.
>
> ## End-to-End Verification
>
> [The model, the date and the answer of your own run of the example go here.]

## What we tested

On 2026-12-24 we ran the code of the entry without a change, in an empty project with the packed package and `ai`
7.1.20. A script took the place of the gateway server, so no model was used.

- The entry fits the `Tool` type of their file, and the example passes the TypeScript compiler.
- The example made two requests to the address of the gateway. The first one offers `purejsimage_look`.
- The script answered with a call that looks for "output power". The second request holds the text with the page and
  the place, and the picture as a `file` part with `image/png`.

Not tested: what the gateway makes of that picture for each provider, and whether a model picks the tool and reads
the value correctly. The first step of the list above covers this for one model.
