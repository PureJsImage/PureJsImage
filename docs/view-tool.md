# What a model sees

## Quick Answer

Drop a picture on [What a model sees](https://purejsimage.com/view/) and choose Claude or GPT.
Your browser makes an overview at the model's size and estimates its tokens. Nothing goes to
a model. Save the overview and the detail separately.

Try the [harbor](https://purejsimage.com/demo-data/app/harbor.png). Look for the number on
the middle tower. The overview can hide small letters. Click a spot, drag a rectangle or
enter X, Y, width and height in pixels of the file and choose **Show part**. X and Y start
at zero. Positions in a rotated photo count from its upright top left. For a map stored
south first, Y starts at the southern row. Choose **Actual size** to see every pixel and
**Fit picture** to see the whole image.

Check codes and numbers at full size. Models can easily misread them when the font is
smaller than 10 pixels in the overview. At 8 pixels, Claude Haiku 5.5 misread 6% of the
codes without warning in [our test](https://github.com/PureJsImage/PureJsImage/blob/main/docs/view.md). At 10 pixels it and Claude Sonnet 5.6
read every code in the test.

Choose a PDF page or figure. Zoom to draw small text again at a larger scale.
Check the notes for missing fonts and other changes.
A PSD can show the saved picture or a layer. You can also open OpenEXR, DNG and GeoTIFF.

## Run it in Node.js

Save the sample as `harbor.png`. This needs version 0.30.0 or newer.
The middle of the detail reads 742.

```js
import { openView } from 'purejsimage'
import { writeFile } from 'node:fs/promises'

const view = await openView('harbor.png', { for: 'claude' })
console.log(view.overview.tokens, view.overview.scale, view.hidden)
const part = await view.zoom({ x: 1120, y: 640, width: 320, height: 320 })
await writeFile('detail.png', part.bytes, { flag: 'wx' })
await view.close()
```
