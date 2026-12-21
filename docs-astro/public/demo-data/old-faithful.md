# Old Faithful, Yellowstone National Park

[USGS Communications and Publishing](https://commons.wikimedia.org/wiki/File:Old_Faithful_(121394).jpg).
The photograph is in the public domain in the United States as a work of the
U.S. Geological Survey. The [corpus manifest](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/corpus/manifest.json)
lists the download and SHA-256 under `old-faithful-6000x4000`.

PureJsImage 0.28.0 resized and re-encoded the full frame twice. The homepage
compresses [the 1680 × 1120 JPEG](old-faithful.jpg) (340,598 bytes). It shows
[a 720 × 480 preview](old-faithful-preview.jpg) (56,901 bytes) until you start.
The 6000 × 4000 source exceeds the upload example’s 12,000,000-byte limit.

## Reproduce the files

With the verified original in the local corpus, run `npm run build` and then
run this module from the repository root with Node.js 26.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
for (const [name, width, quality] of [['old-faithful', 1680, 82], ['old-faithful-preview', 720, 74]]) {
  const photo = await images.open('benchmark/corpus/files/old-faithful-6000x4000.jpg')
  await photo.autoOrient().resize({ width }).jpeg({ quality })
    .toFile(`docs-astro/public/demo-data/${name}.jpg`)
}
```
