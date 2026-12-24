# Photos and uploads

For Node.js, pass a local path. For a browser, pass a File or Blob from the picker to the same function through the application's bundler. An output name must match the returned MIME type.

## Make one checked copy per photo

This example accepts still photos. Save as `uploads.mjs` in the project and run `node uploads.mjs a.jpg b.jpg`. Each output uses its source's whole name to avoid collisions. A failed file leaves the rest of the batch running.

```js
import { writeFile, readFile } from 'node:fs/promises'
import { convert, inspect } from 'purejsimage'

for (const src of process.argv.slice(2)) {
  try {
    const info = await inspect(src)
    if (info.status !== 'open' || !info.image || info.datasets[0]?.frames !== 1) {
      throw new Error('Check the input and choose a still image first')
    }
    const result = await convert(src, { format: 'webp', width: 1024, maxBytes: 100_000 })
    const path = src + '.upload.webp'
    if (result.bytes.byteLength > 100_000 || result.mimeType !== 'image/webp') {
      throw new Error('Unexpected format or size')
    }
    await writeFile(path, result.bytes, { flag: 'wx' })
    const saved = await readFile(path)
    const check = await inspect(saved)
    if (check.status !== 'open' || check.format !== 'WebP' ||
        check.image?.displayWidth !== result.width ||
        check.image?.displayHeight !== result.height ||
        check.datasets[0]?.frames !== 1 || saved.length > 100_000) {
      throw new Error('Check saved file ' + path)
    }
    console.log(path, result.width, result.height, saved.length, result.changes)
  } catch (error) {
    console.error(src, error.message)
    process.exitCode = 1
  }
}
```

## Fit a browser upload

```js
import { convert } from 'purejsimage'

export async function prepareUpload(file) {
  const result = await convert(file, { format: 'webp', width: 1024, maxBytes: 100_000 })
  const copy = new File([result.bytes], 'upload.webp', { type: result.mimeType })
  if (copy.size > 100_000 || copy.type !== 'image/webp') throw new Error('Check upload')
  return { copy, changes: result.changes }
}
```

Check the returned changes before sending anything. File size limits exclude multipart overhead. A Base64 text limit uses `maxBase64Bytes`. When the receiver allows several formats, `accept` can keep the original bytes. Check `unchanged` and `mimeType` before choosing the extension.

## Choices that affect the picture

- Photos are turned upright automatically. Avoid applying EXIF orientation twice. Width and height are bounds by default. For an exact crop use both dimensions and `fit: 'cover'` only when cropping is acceptable. Check final dimensions after size fitting.
- For transparency prefer PNG or WebP. For a JPEG on white use `{ format: 'jpeg', background: '#ffffff' }`. Verify a known background pixel. A PNG or WebP on white needs 0.30.0. Older versions ignore `background` there.
- For a palette TIFF, convert to PNG and compare decoded colors, since palette indices can change. For lossless animated WebP use `convert(input, { format: 'webp', lossless: true })` with no frame selection. Compare decoded frames, durations and loop count.
- Ask before keeping only one frame of an animation. Specify `frame: 0` for a requested first frame. Review `FRAMES_DROPPED` and `PICTURES_DROPPED` for loss of other images.
- Check the requested metadata in the output if preservation or removal matters. Treat `METADATA_NOT_CHECKED` as an unresolved check.
