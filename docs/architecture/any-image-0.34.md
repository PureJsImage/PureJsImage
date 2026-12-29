# Take almost any picture a user uploads. The plan for 0.34

## Goal

People upload phone photos, screenshots, camera files, design files and old formats. An app wants
upright, correct, small files in a web format, with thumbnails and without private data.

- Do it with one call and a memory limit that holds.
- Say what the file was, what the output lost and why, in a form that a program can read.
- Check the finished file before the app stores it.
- Make WebP and AVIF faster, WebP first.
- Show it on one page with 20 real situations.

This work is unreleased. It follows [Will this image job fit?](runtime-memory-0.33.md).

## Decisions

### 1. Three calls stay

`convert`, `convertMany` and `explainConvert` get new fields and options. There is no second API.
A wish about the picture is a recipe field, so it can be saved as JSON. A wish about the host goes
in the third argument. Without a new field, 0.33 output stays the same byte for byte.

```ts
const files = await convertMany(upload, {
  page: { format: 'webp', width: 1600, metadata: 'none' },
  thumb: { format: 'webp', width: 320, height: 320, fit: 'cover', metadata: 'none' },
}, { describe: true, verify: true, maxManagedBytes: 48 * 1024 * 1024 })
```

### 2. Metadata has two named policies

| `metadata` | What the output holds |
| --- | --- |
| Left out | As in 0.33. A named format writes none. `accept` can return a fitting original as it is. |
| `'none'` | No EXIF, IPTC, XMP, comments, thumbnails or bytes after the image. |
| `'basic'` | Capture time, camera make and model, creator, credit and copyright, written fresh. |

`'basic'` is a list of fields. A credit line can name a person, so use `'none'` when nobody may be
named. To copy a whole EXIF block, use `keepExif()` of `createImageLibrary`.

### 3. The first picture that the file names is the picture

The main picture of the file is used, turned upright. Extra pictures, such as a gain map for HDR
screens, a depth picture or a film at the end, are left out and reported. A format that can animate
keeps all frames. `frame: 0` makes a still picture. Pages are never turned into an animation.

### 4. Losses are data

With `describe: true` each entry of `changes` can have `loss`, `from`, `to` and `because`. The result
has `source` with the real format, sizes, turn, color, frames, pictures and the kinds of metadata.
Neither shows the values, such as the position of a photo.

### 5. The bound decides the way, and never the picture

With `maxManagedBytes` or a shared `MemoryBudget` the library picks the first way that fits and gives
the same bytes. `plan.strategy` names it. When no way fits, or no bound is known, the call is refused
before it writes. It never lowers quality or size to fit.

### 6. HEIC stays a separate import

The page loads the experimental reader only after a click on a button next to the patent note.

## Progress

Mark a box when its check has passed. Link the test or the measurement.

### A. Uploads

- [x] A01 `describe` names the main picture, gain map, depth picture, previews, alpha and unknown extras in JPEG, AVIF and HEIC with their sizes. Tests in `tests/convert.test.ts`.
- [x] A02 A film at the end of a phone photo and other bytes after the image are reported. Tests in `tests/convert.test.ts`.
- [x] A03 HEIC reports extra pictures and the same kinds of loss as the same photo in JPEG. Tests in `tests/convert.test.ts`.
- [x] A04 Animation, pages, icon sizes, layers and still pictures have their own `kind`, with counts. Tests in `tests/convert.test.ts`.
- [x] A05 The rule for the main picture and frame is documented and tested for each format. 16 cases in `tests/convert.test.ts`.
- [x] A06 Orientation is right for all eight values in JPEG, PNG, WebP, AVIF, HEIC and TIFF, also when two sources disagree. The pixels of all 48 test files are equal to the turned original as PNG.
- [x] A07 `color: 'keep'` keeps Display P3 and other checked RGB profiles. Every color conversion can be reported. Tests in `tests/upload-preserve.test.ts`.
- [x] A08 Transparency is kept, or filled and reported, in every pair of formats. 600 conversions decoded by another reader, with 416 of 416 expected reports. Tests in `tests/convert.test.ts`.
- [x] A09 A wrong extension or MIME type is reported and does not change the result. Tests in `tests/convert.test.ts`.
- [x] A10 SVG, text, empty and shortened files get a message that says what to do. Tests in `tests/inspect-stray.test.ts`.
- [x] A11 `metadata: 'none'` holds for every output, also when `accept` could return the original. Tests in `tests/upload-preserve.test.ts`.
- [x] A12 `metadata: 'basic'` writes the listed fields in JPEG, PNG, WebP and AVIF. Another reader confirms them. ImageMagick reads the camera and the time from the results of three iPhone photos. Tests in `tests/upload-preserve.test.ts`.
- [x] A13 Each loss can be read by a program. Plan and result agree, and the plan marks what depends on pixels. All 417 conversions of the test uploads agree with their plan.
- [x] A14 `verify: true` opens the finished file again and checks it against the recipe. Tests in `tests/convert-verify.test.ts`.
- [x] A15 `convertMany` gives the same files in any order of recipes. Test in `tests/convert.test.ts`.
- [ ] A16 The set of 145 uploads runs again on the final build, with an independent reader next to it.

### B. Memory

- [x] B01 PNG to JPEG with transparency filled. Tests in `tests/working-memory.test.ts`.
- [x] B02 JPEG with a file limit and `fit: 'inside'`. Tests in `tests/working-memory.test.ts`.
- [x] B03 JPEG to WebP, also with `describe`, `verify` and `metadata: 'basic'`. Tests in `tests/working-memory.test.ts`.
- [x] B04 PNG to WebP, also with `describe`, `verify` and `metadata: 'basic'`. Tests in `tests/working-memory.test.ts`.
- [x] B05 WebP to JPEG and WebP to WebP, also with `describe`, `verify` and `metadata: 'basic'`. Tests in `tests/working-memory.test.ts`.
- [x] B06 `convertMany` with one limit for all outputs, and `explainConvertMany`. Tests in `tests/working-memory.test.ts`.
- [x] B07 `MemoryBudget` for calls that run at the same time. Tests in `tests/working-memory.test.ts`.
- [x] B08 `plan.strategy`. Tests in `tests/working-memory.test.ts`.
- [x] B09 Streaming input for baseline JPEG, with `inputBytes`. Tests in `tests/stream-source.test.ts`.
- [x] B10 Each bound works at the exact number and is refused one byte below, with the same output bytes as the ordinary call. 864 generated calls and 268 calls with the test uploads.
- [x] B11 Pictures with a color profile, a rotation or the original size, and square crops, have a bound too.

### C. Speed and size

- [ ] C01 WebP decoding and thumbnails. Lossless files without a color cache and lossy photos read faster with the same pixels. The quiet measurement is open.
- [ ] C02 Lossy WebP size at equal visual quality. Effort 6 is 4.4% to 5% smaller on 20 pictures and takes 2.5 times as long as effort 4. The quiet measurement is open.
- [ ] C03 Lossless WebP size and speed. The total of 15 test files fell by 10.8%, drawings by up to 44%. The quiet measurement is open.
- [ ] C04 AVIF decoding speed and memory. 10-bit, 12-bit and film grain are faster with the same pixels. Writing is faster with the same bytes. The quiet measurement is open.
- [ ] C05 The weak points in the public ImageScript comparison are measured again and the largest ones repaired. Turning, rotation, half size, JPEG XL and lossless WebP are done. The quiet measurement is open.
- [x] C06 Optional acceleration is only recommended where a whole job gets faster. The API page and the memory guide name the jobs.

### D. The page

- [x] D01 20 examples with clear licences, a credit and checked facts. Tests in `tests/upload-examples.test.ts`.
- [x] D02 The page works with the keyboard, on a phone and without scripts for the static part. The names and announcements for screen readers are tested in the accessibility tree.
- [x] D03 Nothing leaves the browser. No example or reader loads before it is asked for.
- [x] D04 Code for the browser, Node.js, Lambda and a Worker is made from the choices on the page and tested.
- [x] D05 Links, search entry and a Markdown copy for agents.

### E. Hand over

- [ ] E01 Guides, changelog, capability data and README.
- [ ] E02 Fast and slow tests, browsers, size limits, integrations.
- [ ] E03 Final measurements against 0.33.0 on a quiet machine.
- [ ] E04 Independent reviews of code, texts and the page.
