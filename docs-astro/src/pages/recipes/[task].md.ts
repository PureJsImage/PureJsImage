/// <reference types="vite/client" />
import upload from '../../../../examples/jpeg-upload/browser.ts?raw'
import thumbnail from '../../../../examples/jpeg-upload/thumbnail.ts?raw'
import jimp from '../../../../examples/migrations/jimp.ts?raw'
import lambda from '../../../../examples/migrations/lambda.ts?raw'
import sharp from '../../../../examples/migrations/sharp.ts?raw'
import { docsUrl, docsVersion, sample as photo } from '../../data/docs/catalog.ts'
import { gsfHeights, recipes } from '../../data/recipes.ts'

export const prerender = true

const sample = `[sample JPEG](${docsUrl(photo)})`
const install = `npm install purejsimage@${docsVersion}`
const examples = {
  thumbnail: {
    intro:
      'Turn a JPEG Buffer or Uint8Array into a JPEG that fits inside 320 × 320 pixels. This keeps the whole photo upright and never enlarges a small image. For a square avatar, [crop with cover](https://purejsimage.com/resize-image-nodejs/#crop).',
    code: `import { readFile, writeFile } from 'node:fs/promises'
${thumbnail.trimEnd()}

const input = await readFile('photo.jpg')
await writeFile('thumb.jpg', await thumbnail(input), { flag: 'wx' })`,
    run: 'node thumbnail.ts',
    result:
      'The sample produces thumb.jpg at 320 × 197 pixels. For large baseline JPEGs, [resizing in rows](https://purejsimage.com/#memory-model) can save memory. Progressive JPEGs need extra storage between scans.',
  },
  jimp: {
    intro:
      'Replace Jimp read, cover and getBuffer with one function. Pass the original JPEG or PNG so Jimp does not have to decode a full bitmap first. If all you need is WebP, [add it to Jimp](https://purejsimage.com/guides/jimp-webp/) and keep your plugins.',
    code: jimp,
    run: 'node jimp.ts photo.jpg',
    result:
      'Check avatar.jpg for a centered 128 × 128 crop. Small images can grow. Transparent pixels become white. Compare the crop and phone orientation with your current output. JPEG bytes can differ between encoders. [Read a Jimp bitmap instead](https://purejsimage.com/guides/migrate-from-jimp/#bitmap) if you need an existing plugin first.',
  },
  sharp: {
    intro:
      'Use this if packaging native binaries complicates deployment. It replaces a Sharp JPEG preview using rotate, resize and toBuffer with a Buffer and an info object. Keep Sharp if it deploys cleanly and speed is the priority. [Compare the same photo](https://purejsimage.com/blog/javascript-image-processing-benchmarks-2026/).',
    code: sharp,
    run: 'node sharp.ts photo.jpg',
    result:
      'The sample produces preview.jpg at 480 × 296 pixels and logs its dimensions, format and byte count. The photo fits inside 480 × 320 without upscaling. A different resize filter or JPEG encoder can change pixels and file size. [Check metadata and output](https://purejsimage.com/guides/migrate-from-sharp/#verify) before switching.',
  },
  lambda: {
    intro:
      'Build a JPEG thumbnail without a platform-specific binary. This function accepts a JSON object with a jpegBase64 string and returns the same shape. For an S3 event you need to read the object first. If Sharp already works for you, [check the deployment options](https://purejsimage.com/blog/sharp-aws-lambda/#choice) first.',
    code: lambda,
    run: `node --input-type=module <<'JS'
import { readFile, writeFile } from 'node:fs/promises'
import { handler } from './lambda.ts'
const jpegBase64 = await readFile('photo.jpg', 'base64')
const output = await handler({ jpegBase64 })
await writeFile('thumb.jpg', output.jpegBase64, { encoding: 'base64', flag: 'wx' })
JS`,
    result:
      'Expect a 320 × 197 thumb.jpg. The local test makes no AWS calls. Pass standard base64 without a data URL prefix. The handler accepts at most 3,000,000 decoded file bytes and 12 million pixels. [Bundle the handler for Lambda](https://purejsimage.com/blog/sharp-aws-lambda/#zip) after testing.',
  },
}

function codeBlock(language: string, source: string): string {
  return [`\`\`\`${language}`, source.trim(), '```'].join('\n')
}

function browserExample(): string {
  return `Pass a JPEG File or Blob to \`compressPhoto(file, 100_000)\`. It tries quality levels between 45 and 90 and allows a smaller width if necessary. The result includes the JPEG bytes in \`result.data\` and their count in \`result.bytes\`. Omitting the second argument uses the starter's 500 KB limit.

Run \`${install}\` in a browser project with a TypeScript bundler. Save this as \`upload.ts\`.

${codeBlock('ts', upload)}

In your app's entry module, prepare a multipart form from a selected File.

${codeBlock(
  'ts',
  `import { compressPhoto } from './upload'

export async function prepareUpload(file: File, maxBytes = 100_000) {
  const result = await compressPhoto(file, maxBytes)
  const form = new FormData()
  form.append('photo', new Blob([Uint8Array.from(result.data)], { type: 'image/jpeg' }), 'photo.jpg')
  return form
}`,
)}

To test without uploading, serve the ${sample} as \`/photo.jpg\` and add this below the function.

${codeBlock(
  'ts',
  `const response = await fetch('/photo.jpg')
if (!response.ok) throw new Error('Missing photo.jpg')
const file = new File([await response.blob()], 'photo.jpg', { type: 'image/jpeg' })
const form = await prepareUpload(file)
const photo = form.get('photo')
if (photo instanceof File) console.log(file.size, photo.size, photo.type)`,
)}

Expect \`231879 87677 image/jpeg\`. The output is 640 × 395. The 100,000-byte cap applies to the JPEG alone. A multipart request adds overhead. To upload, send the returned FormData as the POST body and check the file again on the server.

Try \`await prepareUpload(file, 1)\`. Expect \`LIMIT_EXCEEDED\` and skip the upload. Ask for a smaller photo or raise the output limit. The input limits are separate (12,000,000 bytes and 24 million pixels).

## Fit a browser upload into 500 KB

Use \`await prepareUpload(file, 500_000)\` to match the starter. The sample grows to 318,616 bytes on the first attempt. If the original already fits and needs no edits, you can keep it.

[Try it locally](https://purejsimage.com/compress-image-before-upload/#try) · [Worker](https://purejsimage.com/compress-image-before-upload/#worker) · [encodeToSize options](https://purejsimage.com/docs/api/encode-to-size.md).`
}

export function getStaticPaths() {
  return recipes.map((props) => ({ params: { task: props.task }, props }))
}

export function GET({ props }: { props: (typeof recipes)[number] }): Response {
  const { task, title, page } = props
  let content: string
  if (task === 'upload') {
    content = browserExample()
  } else if (task === 'gsf') {
    content = `Save the [original GSF](https://purejsimage.com/demo-data/scientific/hela/hela-z.gsf) as \`hela-z.gsf\` and the code below as \`heights.mts\` in the same folder. With Node.js 26, run \`${install}\` and \`node heights.mts\`.

Read two single pixels at zero-based (x, y) coordinates. The file stores metres. Subtract the second height from the first and multiply by 10⁹ to get nanometres.

${codeBlock('ts', gsfHeights)}

Expect \`1.3661323237101897e-6 1.3583223790192278e-6 m\` and \`7.81 nm\`.

[Marxer et al.](https://doi.org/10.5281/zenodo.15789575) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · [Unchanged file, shorter name](https://purejsimage.com/demo-data/scientific/SOURCES.md#hela-section) · [Move the pins](https://purejsimage.com/scientific/?sample=hela)`
  } else {
    const { intro, code, run, result } = examples[task]
    content = `${intro}

To run the TypeScript file directly, use Node.js 24.16 or newer in an empty folder. Save the ${sample} as photo.jpg.

${codeBlock('sh', `npm init -y\nnpm pkg set type=module\n${install}`)}

Save as ${task}.ts.

${codeBlock('ts', code)}

${codeBlock('sh', run)}

${result}

The script keeps existing output files. If you get EEXIST, choose a new output path.${task === 'lambda' ? '' : ' Inputs over 12,000,000 bytes or 24 million pixels exceed the [configured limits](https://purejsimage.com/api/#limits).'}`
  }
  return new Response(
    `# ${title}\n\n${content}\n\n[Full guide](${docsUrl(page)}) · [API errors](https://purejsimage.com/api/#errors) · [More examples](https://purejsimage.com/docs/agents.md)\n`,
    {
      headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
    },
  )
}
