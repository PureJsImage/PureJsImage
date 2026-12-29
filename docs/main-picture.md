# Which picture does convert use?

## Quick Answer

For a still from an animation, set `frame: 0` for the first displayed frame,
`frame: 1` for the second, and so on. Leave out `frame` to keep the animation
when the reader can play it and the only requested format is GIF, WebP, PNG
or AVIF. JPEG and a list of several formats in `accept` take the first frame.

Save [this animation](https://raw.githubusercontent.com/PureJsImage/PureJsImage/main/tests/fixtures/apng/valid/rgba_8bit.png)
as `logo.png`. Run this in Node.js to save its second frame.

```js
import { convert } from 'purejsimage/convert'
import { writeFile } from 'node:fs/promises'

const still = await convert('logo.png', { format: 'png', frame: 1 })
await writeFile('second.png', still.bytes, { flag: 'wx' })
console.log(still.width, still.height) // 4 4
```

## Picture by format

| Input | Picture used by `convert` |
| --- | --- |
| JPEG with MPF, a gain map or depth data | The first JPEG. The other views, gain map and depth picture stay out of the output. |
| HEIC or AVIF still | The primary item, even when a thumbnail or tile comes first. A grid gives one picture assembled from the tiles. Its alpha belongs to that picture. |
| HEIC or AVIF sequence | The displayed frames of the sequence. A still uses the first frame by default, even with a separate cover. |
| TIFF photo | The first page. Use `frame` to pick another page from 0. Reduced copies of a page are sizes of that page. |
| ICO | The largest area. Ties favor greater bit depth, then PNG, then the earlier entry. |
| PSD or PSB | The saved composite. If it is missing or unusable, check `(await inspect(file)).layers` and choose a listed `dataset`. |
| APNG | The animation. A separate static poster is skipped. |
| Animated GIF or WebP | The displayed canvas, including the effects of earlier frames when selecting a later one. |
| JPEG XL | The main image. A separate embedded preview is skipped. |
| Single pictures such as PNG, BMP, TGA and JPEG 2000 | The image itself. |
| PDF | Use `dataset` for a figure from 0 or `page` for a scan from 1. See [PDF pages](pdf-pages.md). |
| Measured files, including TIFF with several image series | Use the [dataset and axis choices](convert.md#measured-values) from `inspect` when the file needs a choice. |

HEIC uses the container's rotation and mirror first. With no container transform,
it uses EXIF orientation. It never applies both turns to the same picture.

Pass `describe: true` in the options for a list of pictures the reader found.
Only entries with a `frame` or `dataset` number can be selected that way.
See [the recipe fields](convert.md#recipe).

HEIC is experimental and needs an explicit import from `purejsimage/codecs/experimental/heic`.
The MIT license grants no third-party patent rights. Users and distributors,
including commercial products and services, must evaluate their own licensing obligations.
