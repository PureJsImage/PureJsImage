import { markdownResponse } from '../data/docs/markdown.ts'
import { quickAnswer, uploadExamples } from '../data/upload/examples.ts'
import { defaults, exampleCode } from '../scripts/upload-worker/settings.ts'

export const GET = () =>
  markdownResponse(
    [
      '# What happens when someone uploads this?',
      '## Quick Answer',
      quickAnswer,
      [
        '| File | What goes wrong | What to do |',
        '| --- | --- | --- |',
        ...uploadExamples.map(
          (e) =>
            `| [${e.title}](https://purejsimage.com/image-upload-test/?example=${e.id}) | ${e.risk} | ${e.remedy} |`,
        ),
      ].join('\n'),
      '[Test an upload in your browser](https://purejsimage.com/image-upload-test/). Pictures stay on the device. Choose a local picture or one of 20 examples.',
      '[Upload guide](https://purejsimage.com/guides/uploads.md) for multiple sizes, privacy and verification.',
      'Read the format from the bytes. Turn the pixels before removing EXIF. A flat copy can lose depth, motion or an HDR gain map. Keep the original for editing.',
      'This example needs a version after 0.33.0. Use npm install purejsimage. Save the following code as resize.mjs and run node resize.mjs photo.jpg. Check the size and changes for each output.',
      `\`\`\`js\n${exampleCode(defaults, 'Node.js')}\n\`\`\``,
      'This code limits the input and decoded pixels. Use explainConvertMany to check all copies together. Set maxManagedBytes to enforce a limit. [Check managed memory](https://purejsimage.com/guides/image-memory.md) before running in a small function. An unknown estimate does not promise a fit.',
      'The experimental HEIC reader needs a separate choice. HEIC can contain HEVC data covered by patents. MIT grants no third-party patent rights. Users and distributors, including commercial products and services, must evaluate their own licensing obligations.',
    ].join('\n\n'),
  )
