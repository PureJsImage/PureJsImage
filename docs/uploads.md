# Accept image uploads

## Quick Answer

Use `convertMany` to make upright WebP files up to 320, 800 and 1600 pixels wide.
The handler strips private tags and checks each file before saving.
By default it limits managed buffers to 80 MiB.

This guide needs a version after 0.33.0. Install it with `npm install purejsimage`. Save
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

Expect 320, 800 and 1600 with `true`. Use a fresh directory per request.
Cap request bytes first. Pass bytes or a path you control.

## Limits

The limit covers supported still JPEG, PNG and WebP resizes, checks and
`metadata: 'basic'`. If the library cannot bound a job, it throws
`UNSUPPORTED_OPERATION`. The handler stops by default. In a separate process
with its own memory limit, call `upload(file, true)` to allow a retry without
the managed limit.
If the job is too large, `LIMIT_EXCEEDED` stops both paths.

Import `explainConvertMany` from the same entry. Before converting, read
`(await explainConvertMany(file, sizes, options)).managedMemory.requiredBytes`.
Rounded up, the bounds were 64 MiB for a 12 MP geyser JPEG and 59 MiB
for the 24 MP sample. Allow extra space for the host and input.
See [memory limits](image-memory.md).

## What people send

See [which picture is used](main-picture.md). Some inputs need the retry above.

| File | What conversion does |
| --- | --- |
| Sideways phone photo | Turns it upright before sizing. |
| HDR photo | Uses the ordinary picture and leaves out the gain map. PQ and HLG become SDR. |
| Motion photo | Leaves out the film. A confirmed clip gives `MOTION_DROPPED`. |
| HEIC | Needs the [experimental reader](#heic). |
| CMYK | Converts to RGB. Check the colors if the original has no profile. |
| Transparent PNG | Keeps transparency. Set `background: '#ffffff'` to fill it with white. |
| Animation | Keeps frames. Set `frame: 0` for the first frame only. |
| TIFF with pages | Uses page zero. Pick another with `frame`. Separate datasets may need a choice. |
| PSD | Uses the merged picture. Pick a layer by its `dataset` number when available. |
| Damaged JPEG | Can fail. Try `tolerantDecoding: 'partial'` only if gaps are OK. |
| Wrong name or MIME type | Reads the header and reports the mismatch. |

## Metadata and color

Use these fields for still JPEG, PNG, WebP and AVIF output.

- Omit `metadata` to strip tags when encoding. With `accept`, a fitting original can
  come back unchanged, including its tags.
- `metadata: 'none'` also excludes EXIF, GPS, IPTC, XMP, comments, thumbnails, maker notes
  and trailing bytes when using `accept`. It cannot hide faces or text in the pixels.
- `metadata: 'basic'` writes fresh tags for capture time with offset, camera make and model,
  creator, credit and copyright. A credit can identify someone. Missing or unsafe fields
  are left out. Animation and data outputs get no fields. Check `METADATA_DROPPED`.
- Omit `color` for the usual sRGB conversion on encoding. Request `color: 'srgb'` explicitly
  when using `accept` to require sRGB.
- `color: 'keep'` keeps a checked RGB profile, including Display P3 on the ordinary picture
  of an HDR phone photo. For CMYK, PQ, HLG, animation or an unusable profile, check
  `recipe.color` for `'srgb'` and `COLOR_CONVERTED` for the reason. An sRGB source needs no change.

Leave out `'basic'` and `'keep'` for GIF. Keeping a profile needs the unbounded path.

## Describe the file

Pass `describe: true` in the third argument. Read `source.format`, `mimeType` and `bytes`.
Compare upright `width` and `height` with `stored` and `orientation`. Check `bitDepth`,
`color.model`, `color.profile` and `color.hdr`.

`kind` distinguishes stills, animation, pages, sizes and layers. `frames` counts frames
in time. `pictures` starts with the main picture and lists up to 64 pictures with roles,
sizes and available selectors. `morePictures` counts the rest. `parts` lists motion,
audio or trailing data. `metadata` lists kinds such as `position`, never the coordinates.
Check `declared` for name and type matches and `unchecked` for gaps. A remote JPEG over
256 KiB can have unchecked trailing data.

### Changes

Read `changes` by `code`. For example, use `files.thumb.changes.find(c => c.code === 'RESIZED')`.
Its `loss` is `'size'`, `from` and `to` give dimensions and `because` names the requested
field when applicable. These fields are optional. In a plan, `possible: true` means the
pixels or encoder trials decide.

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
`details.check`, `details.expected` and `details.actual`. Success cannot prove visual quality.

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

| Code | Meaning | Tell the sender |
| --- | --- | --- |
| `INVALID_INPUT` | Bad data or options | Check the file and settings. |
| `TRUNCATED_INPUT` | Incomplete | Upload the full file. |
| `LIMIT_EXCEEDED` | Limit reached | Send a smaller copy. |
| `UNSUPPORTED_FORMAT` | No reader | Export as PNG or JPEG. |
| `UNSUPPORTED_OPERATION` | Unsupported job | Try another output. |
| `CHOOSE_DATASET` | Several images | Pick an image. |
| `CHOOSE_PLANE` | Stack | Pick a slice. |
| `CHOOSE_COMPONENT` | Several components | Pick a component. |
| `CHOOSE_READER` | Ambiguous format | Tell us the format. |
| `NOT_AN_IMAGE` | No image | Send a picture. |
| `EXPECT_FAILED` | Program condition failed | Check the input. |
| `VERIFICATION_FAILED` | Output failed a check | We could not save this copy. |
| `WORDS_FAILED` | Text reader failed | We could not read the text. |

## HEIC

HEIC is experimental and read only. Allow the retry, add this import and pass
`codecs: [experimentalHeicCodec]` beside `verify`.
With `color: 'keep'`, a supported HEIC photo keeps its Display P3 profile.

```js
import { experimentalHeicCodec } from 'purejsimage/codecs/experimental/heic'
```

HEIC files often carry HEVC data, which patents may cover. The MIT license of this package
grants no third-party patent rights. Users and distributors, including commercial products
and services, must evaluate their own licensing obligations.
