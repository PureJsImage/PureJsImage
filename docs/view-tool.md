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

Choose a supported scan or a figure in a PDF. Text and drawings are not rendered.
A PSD can show the saved picture or a layer. You can also open OpenEXR, DNG and GeoTIFF.

## Run it in Node.js

Save the sample as `harbor.png`. This needs a version after 0.29.0.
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
