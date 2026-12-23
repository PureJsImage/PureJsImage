# Let a model look at a large picture

A model gets a large picture as a smaller copy, and nothing tells it what the copy cannot show.
`purejsimage view` makes a copy that the model gets as it is, says what is too small to see in it,
and shows any part at full size. Every pixel leads back to pixels of the file. It never calls a
model and needs no key. It needs a version after 0.29.0.

## Quick Answer

```sh
npx purejsimage view galaxy.jpg
npx purejsimage view galaxy.jpg --zoom 280,130,160,140
```

1. The first command writes `galaxy-view.jpg` and prints one JSON object. Look at the picture and
   read `hidden`.
2. Zoom to the part that matters, in pixels of the file. That is a new picture with its own JSON.
3. Put the pixel that you found into `position`. Count from zero. `floor` rounds down to a whole pixel of the file.

This is the output for a map of 8,000 x 6,000 pixels, without the size of the file, the help texts
and the token estimate:

```json
{
  "picture": "map-view.jpg",
  "pictureSize": { "width": 1269, "height": 952 },
  "shows": "All of map.png, 8,000 x 6,000 pixels, made 6.3 times smaller.",
  "hidden": "Letters smaller than about 38 pixels of the file are not readable here, and other small marks can be missing. Codes and numbers below about 63 pixels are easily misread. Zoom to see them.",
  "position": { "x": "floor((px + 0.5) * 8000 / 1269)", "y": "floor((py + 0.5) * 6000 / 952)" },
  "zoom": "npx purejsimage view map.png --zoom X,Y,WIDTH,HEIGHT"
}
```

## In code

`openView` takes the same inputs as [`inspect`](inspect.md): a path, bytes, a `URL`, or a `File` in
a browser. It can keep smaller copies for repeated calls of `zoom`. Check `view.notes` for a warning
when they do not fit in memory and the file must be read again. The command opens it each time.

```js
import { writeFile } from 'node:fs/promises'
import { openView } from 'purejsimage'

const view = await openView('galaxy.jpg', { maxEdge: 480 })
const { overview } = view
await writeFile(overview.mimeType === 'image/png' ? 'overview.png' : 'overview.jpg', overview.bytes)
console.log(view.hidden.split('.')[0]) // Letters smaller than about 9 pixels of the file are not readable here, and other small marks can be missing

const part = await view.zoom({ x: 280, y: 130, width: 160, height: 140 })
await writeFile(part.mimeType === 'image/png' ? 'part.png' : 'part.jpg', part.bytes)
const { x, y } = part.toFile(100, 50)
console.log(x, y) // 313 146
await view.close()
```

- `toFile(x, y)` gives the pixel of the file under a pixel of a picture, and `fromFile(x, y)` the
  way back. `view.toFile` is the one of the overview.
- The first argument can also be a [picture address](https://github.com/PureJsImage/PureJsImage/blob/main/docs/picture-addresses.md), such as
  `{ file: 'scan.pdf', page: 5 }`.
- `shows` names the page, figure or color that you chose, such as `All of scan.pdf, "page" 5`.
  Then "Nothing" in `hidden` is about that picture and not about the whole file.
- Each picture has `bytes`, `mimeType`, `width`, `height`, `tokens`, `region`, `shows` and `hidden`.
- `view.tiles()` makes every part at full size, for a program that cannot ask twice. `count` and
  `tokens` are known before the first part is made. More than 40 parts need `{ most: 80 }`. Zoom
  costs less in most cases.
- Call `view.close()` when you finish. Passing a signal to `openView` and cancelling it also
  closes the view. You can still read the pictures you already have.

## Size of the pictures

| `for` | Longest side | Most tokens |
| --- | ---: | ---: |
| `claude` (default) | 1,568 | 1,568 |
| Claude 4.7 and later, by full name, such as `claude-opus-5-6` | 2,576 | 4,784 |
| `gpt`, or a name from `gpt-5.2` on, with `detail` set to `high` | 2,048 | 3,000 |

These are the limits that [Anthropic](https://platform.claude.com/docs/en/build-with-claude/vision)
and [OpenAI](https://developers.openai.com/api/docs/guides/images-vision) named on 2026-12-22. A
picture at the default size is taken by all of these models. For another model, set `maxEdge` and
`maxTokens`, or `--max-edge` and `--max-tokens`. Tokens are an estimate from the rule of the vendor.

`hidden` counts words as readable from a font size of 6 pixels in the picture, and codes and numbers
from 10. We asked Claude Sonnet 5.6 and Haiku 5.5 to read 1,152 groups each, in 16 pictures:

| Font size in the picture | Words read | Codes read | Codes misread without a warning |
| ---: | ---: | ---: | ---: |
| 4 | 90%, 35% | 23%, 0% | 17%, 0% |
| 6 | 100%, 96% | 90%, 65% | 10%, 27% |
| 8 | 100%, 100% | 100%, 94% | 0%, 6% |
| 10 | 100%, 100% | 100%, 100% | 0%, 0% |

Chinese characters needed 8 and 10 pixels.

## What you get for each kind of image

| Image | What happens |
| --- | --- |
| A photo that is stored turned | It is shown upright. `x` and `y` count pixels of the upright photo. `stored`, or `storedPosition` in the JSON, is the place in the stored rows. |
| Measured values, such as 16-bit samples | They get one range from the whole image: the 1st and 99th percentile. It is in `range` with its unit, and every part keeps it. |
| 8-bit gray | Shown as it is. When all values are close together, such as the numbers of classes, they are spread, and `range` says so. |
| A map with its southern row first | North is at the top. `y` still counts rows of the file. |
| A page more than about 3.5 times as high as wide | It is cut into strips next to each other. Each strip has its own line in `position`. |
| A small picture | It is enlarged by a whole number, so that single pixels can be seen. |
| Transparent parts | They become white. Black or gray is used when much of the picture would disappear on white. |
| A PDF | Choose a scanned page with `page` or a figure with `dataset`. `inspect` lists both. Pages are not rendered. |
| OpenEXR and DNG | The color picture. `channel: 'R'` or `dataset: 0` shows the stored values. |
| Several images, planes or values | The first one, and `hidden` says what else there is. If the file leaves it open which one is meant, the command prints a choice with a command that works. |

A GeoTIFF or slide with stored smaller copies gives its overview from them, and a zoom reads only
the tiles under it.

## Options

Except for `store`, the command takes these options as flags, such as `--max-edge 1024` and `--range 0,4095`.

| Option | Meaning |
| --- | --- |
| `for`, `maxEdge`, `maxTokens` | The size of the pictures. |
| `range` | The values that become black and white. |
| `background` | A color such as `#ffffff` behind transparent parts. |
| `dataset`, `page`, `at`, `channel`, `frame`, `axes`, `component` | Which image, plane or value to show. |
| `store: 'disk'` | In code only. Try a temporary file for smaller copies. The default is memory. |

Disk storage lasts until `close()`. Allow up to 4/3 of the decoded image size in free space.
It can save memory but the system may count cached pages toward process memory. Reads can
take longer. Browsers need a worker. If storage is unavailable, the copies stay in memory.

The command chooses PNG or JPEG for each picture. `--output NAME.png` sets the format and
the name. A file that is there and differs is only replaced with `--overwrite`.
