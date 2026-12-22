# Blocks: image operations that all fit together

Status: approved, 21 December 2026. The connector and six blocks are built and unreleased. See
[What is built](#what-is-built). The measurements under "What the prototype showed" come from a
throwaway prototype on `f0e0b883`, one local run each.

The approved [next cycle](image-programs.md) builds on this page and lists the points it changes.

## Goal

An agent should be able to build any image program from small parts, on any file we can open,
without writing glue. `inspect` says what a file is. [`convert`](convert.md) handles the common
conversions. Blocks cover everything else.

```js
import { open } from 'purejsimage/blocks'

const cells = (await open(file))
  .region({ x: 136000, y: 52000, width: 1536, height: 1024 })
  .threshold({ below: 'auto' })
  .split()
  .objects()

const table = await cells.table()
const picture = await cells.outline().file({ format: 'webp', maxBytes: 100_000 })
```

The same lines should work on a phone photo, a microscope stack, a height map and a 6.9 GB slide,
in the browser and in Node.js.

## What the prototype showed

One chain (crop or blur, threshold, find objects, measure) ran on four unrelated formats over the
operations we already have.

| File | Objects found | Time |
| --- | ---: | ---: |
| 6.9 GB NDPI blood smear, 1,536 x 1,024 region | 766 | 1.1 s |
| Hubble galaxy JPEG | 4 | 0.3 s |
| GSF height map, in metres | 39 | 0.15 s |
| Leica LIF stack, one plane and channel | 55 | 0.3 s |

- The chain is one line. The checked-in example for the same job
  (`examples/scientific-application-platform/index.ts`) is a 118-line function.
- The LIF chain saved as 190 bytes of JSON. Running the saved copy gave the same 55 objects with the
  same areas.
- The parts connect, but the results are crude. Touching blood cells count as one object. On the
  tilted height map, a large part of the background counts as one object. Better answers need
  blocks we do not have: automatic threshold, background removal and splitting.

### Where the parts did not fit

| Problem found | Rule that fixes it |
| --- | --- |
| Photos and scientific files open as different types. A JPEG is refused: "A numeric operation needs a native dataset" | One image type for every file |
| JPEG, PNG, WebP, TIFF and JP2 have an adapter to the scientific type. GIF, AVIF and JPEG XL do not | Every codec gets one |
| A 24 MP JPEG takes 20 s. One decode takes 0.9 s, but the photo is decoded again for each of 384 tiles | Read formats without random access once, in order |
| Every step repeats `displayAxes` and `fixedIndices`, and they change after a slice | Choose the plane once, in `open` |
| Pixel positions after a crop count from the crop, so they cannot be used as the next `region` | Positions always count from the source image |
| No operation draws a result. Outlines took about 25 lines by hand | Drawing results is a block |
| The error says "node s4 failed" and hides the cause | Errors name the step, the cause and a fix |
| Blur failed on NDPI, and NDPI files lost their physical scale | Library defects, being fixed now |

## The connector

Three kinds of value pass between blocks, and no others:

| Value | What it holds |
| --- | --- |
| Image | A grid of samples with named axes, units and position. Nothing is read until needed |
| Table | Named columns with units. Positions are in source pixels and in physical units when known |
| File | Bytes, type and size |

Every block follows the same rules:

1. **It accepts any image we can open.** A block may refuse for a stated reason, such as needing a
   physical scale. It may not refuse because of the file format.
2. **It reads only what it needs.** It states how many neighbouring pixels it uses. The runtime
   handles tiles, edges, caching, cancelling and the memory limit.
3. **It keeps units and position.** A measurement after a crop, blur and resize still points at the
   right place in the original file.
4. **It is data.** A block is a name and JSON parameters. A chain can be saved, compared, sent to a
   worker or another agent, and run again.
5. **It describes itself.** One definition produces the TypeScript type, the command-line flags, the
   docs entry and the tool definition an AI model receives. None of these is written by hand.
6. **It can be checked by looking.** `look()` returns a small labelled picture of every step, so an
   agent that can see images finds the step that went wrong.

## Writing a new block

This is the part that makes the set open-ended. An agent writes only the pixel loop:

```js
import { defineBlock } from 'purejsimage/blocks'

const localContrast = defineBlock({
  name: 'my.local-contrast',
  neighbours: 2,
  parameters: { strength: { type: 'number', minimum: 0, default: 1 } },
  run(input, output, { strength }) {
    // Plain typed arrays, one tile at a time.
  },
})
```

The runtime supplies the rest, so the new block works on every format, on files larger than memory
and in the browser. It chains, saves and describes itself like a built-in one. A saved program that
uses a custom block names it, and running that program without the block fails with its name.

## One program, four ways to run it

| Where | How |
| --- | --- |
| JavaScript | The chain above |
| JSON | `{ "version": 1, "open": { "dataset": 0 }, "steps": [{ "threshold": { "below": 110 } }, { "objects": {} }] }` |
| Command line | `purejsimage run cells.json slide.ndpi --table cells.csv --picture cells.webp` |
| AI tools | `describeBlocks()` returns tool definitions. A separate `@purejsimage/mcp` package serves them |

A straight chain needs no names. A step that uses two inputs, such as subtracting one image from
another, refers to an earlier step by a name given to it.

A `convert` recipe is a short form of a program with a fixed order. The approved recipe does not
change.

## The set

Existing operations become blocks through one wrapper each. The new ones are independent of each
other, so agents can build them at the same time.

| Group | Exists today | New |
| --- | --- | --- |
| Select | region, level, slice, projection | montage, stitch |
| Clean | blur, sharpen | median, background removal, local contrast |
| Shape | resize, resample, rotate, flip | align two images, warp |
| Combine | composite, band math | difference, ratio, merge channels into color |
| Find | threshold, objects | automatic threshold, split, edges, peaks, fill and trim shapes |
| Measure | statistics, histogram, profile, terrain | compare two images, distance, focus |
| Show | window, lookup table, palettes | outline, labels, scale bar, legend, side by side |
| Write | JPEG, PNG, WebP, AVIF, GIF, NPY | TIFF, JPEG XL, OME-Zarr, CSV, several files per run |

FFT comes after this set.

## What is built

`purejsimage/blocks` and `purejsimage/blocks/node` have `open`, `run`, `defineBlock`,
`describeBlocks` and the blocks `region`, `gray`, `blur`, `threshold`, `objects`, `statistics` and
`outline`. The [blocks guide](../blocks.md) describes them. The other blocks, the
`purejsimage run` command and the MCP package on this page do not exist yet. Neither do
`split()` and `threshold({ below: 'auto' })` from the first example.

The four prototype files give the same counts through the public API with no special cases. The
prototype measured the red component, so the two color files need `component: 0` for that. Counting
objects in a 24 MP color JPEG takes 2.8 s with about 210 MiB of peak process memory. That meets the
stage 1 target.

These points differ from the design or are still open:

- A program made only of photo steps also runs on the analysis graph. The three blocks that would
  need the existing pipeline, `resize`, `rotate` and `flip`, are not built. Decide this again when
  they are.
- Blur is slow on large photos. At 24 MP it took 6.5 s with sigma 1 and about 60 s with sigma 20.
- `look()` on a 24 MP photo takes about 8 s.
- `maxBytes` lowers the quality but cannot make a picture smaller, because there is no `resize`.
- Without `component`, color images are measured in gray. Images with several other values per pixel
  need a choice, and `look()` names the one that was used.
- Each result opens the file again. One call that returns the table, the outline and the picture
  together would save that work on large files.
- Tables give positions in pixels and in the physical unit of the file. They have no map
  coordinate columns.

## When a block is accepted

Writing code is cheap now. Knowing that it is right is the hard part, so the checks come first and
every block has to pass the same ones:

- It matches an independent reference, such as scikit-image, ImageJ or GDAL, within a stated
  tolerance. References are test tools only and never ship.
- It runs on one small file from every reader. One shared test covers every block with every format.
- Processing in tiles gives the same result as processing the whole image.
- It stays inside the memory limit on an image larger than that limit.
- It gives the same values in Node.js, Chromium, Firefox and WebKit.
- An agent that has only the generated description uses it correctly.

## How we know it helps

Our evidence so far is weak. In the last like-for-like agent test, PureJsImage passed 6 of 6 tasks
and Python passed 5 of 6. Before building the full set, we write twenty tasks and run them with and
without PureJsImage. Ten are the conversion tasks already planned. Ten need several steps, such as
"count the cells and show me which ones you counted". We record passes, steps, tokens and wrong
answers that looked right, and we publish the results either way.

## Build order

| Stage | Work | Runs in parallel |
| --- | --- | --- |
| Now | The five `inspect` fixes, URL input and the two NDPI defects | Yes, four agents |
| 1 | The connector: `open`, programs, `run`, `look`, `describeBlocks`, `defineBlock` | No. Everything depends on it |
| 1 | The twenty agent tasks and the shared block test | Yes, beside the connector |
| 2 | `convert`, wrappers for existing operations, each new block, each new output format | Yes, one agent each |
| 3 | MCP package, a browser page to try chains, agent runs, release review | Yes |

Stage 1 is finished when the four files above run through the public API with no special cases, and
the 24 MP photo takes less than 3 seconds.

`inspect` can still ship in 0.29 before any of this.

## Limits

- The core stays pure JavaScript with no runtime dependencies. WASM and WebGPU versions of a block
  stay separate imports that the caller registers.
- `resize().jpeg()` and plain photo conversion keep the existing low-memory pipeline.
- No AI models are included. A model's output, such as a mask, can enter as an image.
- HEIC stays an explicit experimental import.
- Custom blocks run as trusted code. They are not a sandbox.

## Approved decisions

1. **One engine for blocks.** Blocks run on the analysis graph, and a program made only of photo
   steps uses the existing pipeline. This replaces the rule in the
   [platform plan](application-platform.md) that saved analysis graphs cannot run image pipeline
   stages.
2. **Alignment and splitting objects are no longer deferred.** `ROADMAP.md` had deferred
   registration and segmentation. The prototype could not count touching cells without splitting.
3. **Test tasks before the full set.** The connector and the tasks come first, and the results
   decide which blocks are built next.
