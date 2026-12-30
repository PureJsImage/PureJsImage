# Accept image uploads

## Quick Answer

Use `convertMany` to make upright WebP files up to 320, 800 and 1600 pixels wide.
This example strips private tags, checks each output and caps managed buffers at 80 MiB.

This guide needs version 0.34.0 or newer. Install it with `npm install purejsimage`. Save
[the sample](https://raw.githubusercontent.com/PureJsImage/PureJsImage/main/benchmark/agent-tasks/inputs/geyser.jpg) as `geyser.jpg`
and the example as `upload.mjs`. Then run `node upload.mjs`.

```js
import { convertMany } from 'purejsimage/convert'
import { writeFile } from 'node:fs/promises'

export async function upload(file, allowUnbounded = false) {
  const webp = width => ({ format: 'webp', width, metadata: 'none' })
  const sizes = { thumb: webp(320), card: webp(800), page: webp(1600) }
  const checks = { describe: true, verify: true }
  const options = { ...checks, maxManagedBytes: 80 * 1024 * 1024 }
  try {
    return await convertMany(file, sizes, options)
  } catch (e) {
    if (allowUnbounded !== true || e.code !== 'UNSUPPORTED_OPERATION' ||
        e.details?.limit !== 'maxManagedBytes') throw e
    return convertMany(file, sizes, checks)
  }
}

const files = await upload('geyser.jpg')
for (const [name, file] of Object.entries(files)) {
  await writeFile(name + '.webp', file.bytes, { flag: 'wx' })
  console.log(name, file.width, file.height, file.checks.some(c => c.name === 'decodes' && c.ok))
}
```

Expect 320, 800 and 1600 with `true`. Cap uploads first. Pass bytes or a trusted path.
Write to a fresh directory. Publish it only after all writes succeed.

## Limits

See [managed limits](image-memory.md).
For an unknown bound, refuse or retry with `upload(file, true)` in a separately
limited process. `LIMIT_EXCEEDED` stops both paths.

Import `explainConvertMany` from `purejsimage/convert`. Check
`(await explainConvertMany(file, sizes, options)).managedMemory.requiredBytes`.
The 24 MP sample needs 59 MiB for these three files.
Allow extra space for input and runtime.

## What people send

See [picture selection](main-picture.md). Set `describe: true` to report losses and mismatches.

| File | What conversion does |
| --- | --- |
| Sideways phone photo | Turns it upright before sizing. |
| HDR photo | Gives the SDR picture without the gain map. An HDR main picture uses its map to become SDR. |
| Motion photo | Leaves out the film. A confirmed clip gives `MOTION_DROPPED`. |
| HEIC | Needs the [experimental reader](#heic). |
| CMYK | Converts to RGB. Check the colors if the original has no profile. |
| Transparent PNG | Keeps transparency. Set `background: '#ffffff'` to fill it with white. |
| Animation | WebP, GIF, PNG and AVIF can keep frames. JPEG defaults to frame 0. |
| TIFF with pages | Uses page zero. Pick another with `frame`. Separate datasets may need a choice. |
| PSD | Uses the merged picture. Pick a layer by its `dataset` number when available. |
| Damaged JPEG | Can fail. Try `tolerantDecoding: 'partial'` only if gaps are OK. |
| Wrong name or MIME type | Check `TYPE_MISMATCH`. Bare bytes have no name or MIME type. |

## Metadata and color

These fields apply to still JPEG, PNG, WebP and AVIF.

- Encoding strips tags by default. `accept` can return the original with its tags.
  Set `metadata: 'none'` to exclude EXIF, GPS, IPTC, XMP, thumbnails, comments,
  maker notes and trailing data. Faces and text in pixels remain.
- `metadata: 'basic'` rebuilds available fields for capture time with offset, make,
  model, creator, credit and copyright. Credits can identify people.
  Animation and data outputs omit them.
- Encoding normally uses sRGB. With `accept`, set `color: 'srgb'` to convert a
  non-sRGB original even when it fits.
- `color: 'keep'` retains a compatible RGB profile. For CMYK, PQ, HLG,
  animation or bad profiles, check `recipe.color` and `COLOR_CONVERTED`.

Omit `'basic'` and `'keep'` for GIF.

## SVG and canvas

Pass `rasterizeSvg(text)` from `purejsimage/svg` or sRGB `ImageData` to `convert`.
Request `getImageData(x, y, w, h, { colorSpace: 'srgb' })` for a P3 canvas.
Keep borrowed pixels unchanged until done. Neither input has a managed bound.

## Describe the file

With `describe: true`, read `source.format`, `mimeType`, `bytes`, `bitDepth`,
`color` (model, profile, HDR) and upright `width` and `height` versus `stored`.
Color fields can be absent. Treat `{}` as unknown.
Check `declared` for mismatches and `unchecked` for gaps.

`kind` distinguishes stills, animation, pages, sizes and layers. `frames` counts
frames in time. `pictures` lists up to 64 pictures, main first. `morePictures`
counts the rest. `parts` lists motion, audio or trailing data.
`metadata` lists kinds like `position` without coordinates.

### Changes

Try `files.thumb.changes.find(c => c.code === 'RESIZED')`.
Its `loss` is `'size'`. Optional `from` and `to` give dimensions and `because`
names the setting. A plan marks uncertain changes with `possible: true`.

| Code | Meaning |
| --- | --- |
| `RESIZED` | Dimensions or region changed. |
| `LOSSY_ENCODING` | Encoding can change pixels. |
| `COLOR_CONVERTED` | Color space changed. |
| `HDR_TO_SDR` | Output has standard dynamic range. |
| `MOTION_DROPPED` | Film omitted. |
| `AUDIO_DROPPED` | Sound omitted. |
| `TIMING_ROUNDED` | Frame delay changed. |
| `LAYERS_MERGED` | Used the composite. |
| `TYPE_MISMATCH` | Name or MIME type disagrees with bytes. |
| `TURNED` | Orientation corrected. |
| `METADATA_DROPPED` | Tags or profile omitted. |
| `METADATA_NOT_CHECKED` | Some facts are unknown. |
| `ALPHA_FLATTENED` | Transparency filled or reduced. |
| `VALUES_TO_COLORS` | Measurements displayed as colors. |
| `PRECISION_REDUCED` | Fewer bits per sample. |
| `LEVEL_USED` | Used a smaller copy. |
| `FRAMES_DROPPED` | Other frames or pages omitted. |
| `DATASETS_DROPPED` | Other datasets omitted. |
| `PLANES_DROPPED` | Other planes omitted. |
| `PICTURES_DROPPED` | Extra pictures omitted. |
| `PARTS_NOT_DRAWN` | Effects, inks or trailing data omitted. |
| `UNITS_DROPPED` | Units lost. |
| `POSITION_DROPPED` | Map position lost. |
| `QUALITY_CHOSEN` | File limit lowered quality or size. |
| `BLANK_OUTPUT` | Uniform or clear pixels. |
| `VALUES_SCALED` | Sample scale changed. |
| `VALUES_CLIPPED` | Values outside the range clipped. |
| `MISSING_SAMPLES` | Missing samples shown as colors. |
| `SOURCE_SHORTENED` | Incomplete decode. Get a complete copy. |

## Verify the result

`verify: true` reopens collected bytes, including unchanged files. A sink cannot be used.
Read `checks` for each `name`, `ok`, `expected` and `actual`. On `VERIFICATION_FAILED`, read
`details.check`, `details.expected` and `details.actual`. Checks test policy.
`basic` can pass with no fields and `keep` can pass without ICC. For print, compare
ICC bytes and required fields before and after. IPTC credit can move to XMP.

| Check | What is compared |
| --- | --- |
| `format` | File signature, format and MIME type |
| `size` | Width and height |
| `bytes` | Length and file or Base64 limits |
| `frames` | Frame count |
| `orientation` | Upright display |
| `alpha` | Transparency when required or forbidden |
| `metadata` | Tags and extra data against policy |
| `color` | Color signal or retained profile |
| `decodes` | Rows of every frame or data samples |

## Errors

Ask before retrying a JPEG with `{ ...recipe, ...error.details.suggested }`.
Show the `SOURCE_SHORTENED` message. Rows may be gray or colors wrong.

| Code | Meaning | Tell the sender |
| --- | --- | --- |
| `INVALID_INPUT` | `details.input` can be `svg`. Bad ICC can give `details.suggested`. | Check the file or export PNG. |
| `TRUNCATED_INPUT` | A JPEG can give `details.rows` of `details.height` and suggest `tolerantDecoding: 'partial'` | Upload the full file. |
| `LIMIT_EXCEEDED` | Limit reached | Send a smaller copy. |
| `UNSUPPORTED_FORMAT` | `details.input` can give `text`, `html`, `empty` or `archive` (ZIP or DOCX), audio or video | Export PNG or JPEG. |
| `UNSUPPORTED_OPERATION` | Read `details.alternatives` for managed limits | Try another output. |
| `CHOOSE_DATASET` | Several images | Pick an image. |
| `CHOOSE_PLANE` | Stack | Pick a slice. |
| `CHOOSE_COMPONENT` | Several components | Pick a component. |
| `CHOOSE_READER` | Ambiguous format | Tell us the format. |
| `NOT_AN_IMAGE` | No image | Send a picture. |
| `EXPECT_FAILED` | Program condition failed | Check the input. |
| `VERIFICATION_FAILED` | Output failed a check | We could not save this copy. |
| `WORDS_FAILED` | Text reader failed | We could not read the text. |

## HEIC

HEIC is experimental and read only. Refuse it if the managed limit is required.
Otherwise allow the retry, add this import and pass
`codecs: [experimentalHeicCodec]` beside `verify`.
With `color: 'keep'`, a supported HEIC photo keeps its Display P3 profile.

```js
import { experimentalHeicCodec } from 'purejsimage/codecs/experimental/heic'
```

HEIC files often carry HEVC data, which patents may cover. The MIT license of this package
grants no third-party patent rights. Users and distributors, including commercial products
and services, must evaluate their own licensing obligations.
