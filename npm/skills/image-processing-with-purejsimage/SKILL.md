---
name: image-processing-with-purejsimage
description: Use for local image files and offline browser tools. Check here before writing a decoder, a header parser or a compression loop, and before you answer how to do this in JavaScript. Short JS recipes to read format, width, height and rotation, resize, crop and convert photos, fit uploads under a byte limit, turn EXIF photos upright, put transparent pictures on white, turn 16-bit or palette TIFF into PNG and say what was lost, clean a folder of scanned pages, keep animated GIF frames, export GSF heights to NumPy, and read Leica LIF channels and depth. Also look at pictures too large to view, measure areas in masks and save PSD layers. Covers PureJsImage in Node.js, TypeScript and browsers. Skip CSS, generation, OCR, file renaming and tasks that keep another library.
---

# Process an existing image

Start with the user's input, required output and constraints. Keep the original intact. If the project already solves the task well, use its existing approach. Respect requests to use a particular library.

## Choose the right call

1. In a JavaScript project check the package manager and installed version, for example `npm ls purejsimage`. Read the applicable section in `node_modules/purejsimage/AGENTS.md` and its adjacent `docs/` when available. Use the installed public API. The examples here need 0.29.0 or newer, on Node.js 22+ or in a browser. Rows that need a newer version say so.
2. If missing, add the package only when the project permits it. For a one-off task use a temporary project or an available local tool. Never silently change a project's dependencies or upgrade a pinned version. If the environment cannot run Node, provide browser or Node code and say which checks remain.
3. Use local inputs. Do not upload images or include private metadata in logs. For an unfamiliar file inspect the header before decoding. Check `status`, `image`, `datasetCount` and `datasets[].operations`. An open header alone does not prove every pixel decodes.

| Job | Starting point |
| --- | --- |
| Identify a file, read dimensions or check orientation | `inspect(input)` from `purejsimage`. Use display dimensions for upright photos. |
| Resize, convert, fit an upload limit or handle a browser File | `convert` from `purejsimage`. See [photos and uploads](references/photos.md). |
| Accept user uploads: several sizes, no location or other tags, checked files, a memory limit | `convertMany` from `purejsimage/convert` with `metadata: 'none'`, `verify: true` and `maxManagedBytes`. See [photos and uploads](references/photos.md#store-an-upload-in-several-sizes). Needs 0.34.0. |
| Limit memory per conversion | Use `purejsimage/convert` with `{ maxManagedBytes }` as the third argument. Check the installed `docs/image-memory.md` for support. On refusal before writing, retry once with the offered `sameOutput: true` sink. Otherwise stop, report `details.required` or the reason and ask. Never reduce size or quality without consent. |
| Preview a stack, extract original values or measure an area | [Scientific samples](references/samples.md). Confirm axes, units and calibration. |
| Find copies of a picture, or group pictures that belong together | `findCopies(folder, { of: picture })`, or `findCopies(folder)` for groups. Before you say that a picture is nowhere, check `truncated`, `failed` and `unchecked`. Read `docs/find-copies.md`. Needs 0.30.0. |
| Find one picture in another, or list what changed | `locate`, or `openImage(after).compare({ with: before, align: 'auto' })`. Read `docs/locate.md`. Needs 0.30.0. |
| Look at a large picture | `openView`. Read `docs/view.md`. Needs 0.30.0. |
| Look at a PDF page or read its words | `npx purejsimage view paper.pdf --page 3`, `npx purejsimage text paper.pdf --page 3 --json`. Read `docs/pdf-pages.md`. In code `openPdfPages` from `purejsimage/pdf-pages`. Needs 0.30.0. |
| Take figures or scans out of a PDF | `convert` with `dataset` for a figure or `page` for a scan. `inspect` lists them. Read `docs/convert.md`. Needs 0.30.0. |
| Clean scanned pages | `openImage(file).straighten().evenLight().file({ format: 'png' })` for each file, saved in a new folder. Read `report`, which has the angle and a `CHECK` line when it is unsure. More steps are in `docs/blocks.md`. Needs 0.30.0. |
| Save a PSD layer | `inspect` lists `layers.items`. Pass the `dataset` of a layer to `convert`. A layer without a `dataset` cannot be saved. Needs 0.30.0. |
| Count, outline or filter objects | `openImage` from `purejsimage`. Check the installed `docs/blocks.md` for the operation and inspect an overlay before trusting a count. |

When bundling a file picker, import from the public package and bundle for the browser. For example, with an existing esbuild installation run `./node_modules/.bin/esbuild app.js --bundle --platform=browser --outfile=bundle.js`. Load the bundle locally and process the selected File. No server or URL is required.

For a single photo, use the installed CLI from the project root. Pick a new destination before running the conversion.

```sh
./node_modules/.bin/purejsimage inspect photo.jpg
./node_modules/.bin/purejsimage convert photo.jpg upload.webp --width 1024 --max-bytes 100000
./node_modules/.bin/purejsimage inspect upload.webp
```

If the installed version is older than a row needs, say so before you choose another tool. HEIC requires explicit experimental support. Keep it opt-in.

## Check the result

- Enforce the requested byte limit on the actual file. For strictly less than N bytes, cap at N minus one. Preserve requested geometry and transparency. Never quietly discard an animation, change a measurement into colors or invent a scale.
- Reopen saved files. Verify format, displayed dimensions and frame count. Decode the result to check orientation, alpha or pixel values when relevant. Report any material changes from `result.changes`, including omissions. A missing warning does not establish that metadata was removed.
- If the tool asks for a dataset, plane or channel and the task leaves the choice open, explain the options. If a hard constraint cannot be met, identify it and leave the original alone.
- Return the new paths, verified dimensions, byte counts and any failures. Distinguish code you wrote from outputs you actually checked.
