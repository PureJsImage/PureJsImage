# PureJsImage roadmap

<a name="north-star"></a>

PureJsImage helps people and coding agents read, convert, compare and measure images in Node.js and browsers.
A service should be able to make thumbnails on a small AWS Lambda instance.
Someone checking a report or a microscope image should be able to trace a number back to the file.

Run `npx purejsimage inspect photo.jpg` in Node.js with your own photo or [this sample](benchmark/agent-tasks/inputs/geyser.jpg) saved as `photo.jpg`.
The sample should report a width of 6000 and a height of 4000.
Check the dimensions before [making a thumbnail](docs/image-pipeline.md#make-a-jpeg-thumbnail).
See the [manifest](capabilities/manifest.json) for the exact formats and limits. See the [changelog](CHANGELOG.md) for releases.

<a name="near-term-priorities"></a>

## Current plan

For 0.34, [turn almost any uploaded picture](docs/uploads.md) into an upright web file, read what
was lost, and keep several sizes under one memory limit.
The [checklist](docs/architecture/any-image-0.34.md#progress) tracks the work and local measurements.

## Previous plans

For 0.33, [check whether a photo resize fits](docs/image-memory.md) and retry with a sink
when it can write the same file.
The [checklist](docs/architecture/runtime-memory-0.33.md#progress) has its measurements.

[Answers that can be checked](docs/architecture/evidence.md) is the plan after 0.31.
The main job is to answer a question across a folder and let someone check each answer.
The examples are power limits in test reports, peak ratios on a Raman map and changes to a photo catalog.
The [progress list](docs/architecture/evidence.md#progress) tracks delivery. Command names may change.

- [Check more files and fix intermittent browser failures](docs/architecture/evidence.md#0-clean-up) so examples show the selected file. Add citation instructions to the PDF guide.
- [List operations in `inspect`](docs/architecture/evidence.md#1-the-file-says-what-you-can-do-with-it) with commands that use the axes and units of the actual file.
- [Score the tasks before changing the readers](docs/architecture/evidence.md#21-the-test-set-comes-first) so users can see which answers improve.
- [Cite a number](docs/architecture/evidence.md#22-citations-with-numbers) and repeat the calculation from the original samples when someone reopens it.
- [Ask for a table cell by row and heading](docs/architecture/evidence.md#23-ask-by-name) even when you do not know the value.
- [Flag doubtful matches](docs/architecture/evidence.md#24-rows-and-headings-of-real-tables) with a goal of at most one silent mistake and at least 70 exact answers per 100 values on unseen documents.
- [Run a job over a folder](docs/architecture/evidence.md#25-a-folder-of-files), resume it and check the results offline. Keep missing and uncertain answers in the table.
- [Supply a text reader for scans](docs/architecture/evidence.md#26-words-of-scanned-pages) and see which words came from it and when its confidence was low.
- [Compare two PDFs](docs/architecture/evidence.md#27-two-versions-of-a-document) with citations on both sides and moves shown separately from edits.
- [Check agent tools in their hosts](docs/architecture/evidence.md#3-be-there-when-the-agent-starts) and use a local filings application to find missing steps.
- [Compare pixels and values with other readers nightly](docs/architecture/evidence.md#4-compare-with-other-readers) and show which stable formats have fewer than three independent sources.
- [Publish a larger comparison after release](docs/architecture/evidence.md#5-the-large-experiment) so users can judge accuracy, silent errors, time and cost in their own environment.

<a name="ordinary-image-delivery-plans"></a>
<a name="continuing-codec-and-raster-work"></a>

## Ordinary image priorities

AVIF decoding and WebP speed come first for web pictures. One can proceed alongside the evidence work.
The other entries are proposals.

<a name="6-faster-avif-decoding"></a>
<a name="7-webp-speed-and-compression-quality"></a>

- [Halve TypeScript AVIF decode time on the fox photo](benchmark/optimization-log.md#avif-thumbnail-decode-december-12-2026) and check thumbnail time, pixels and peak memory separately.
- [Speed up WebP thumbnails and lossless graphics](benchmark/ordinary/README.md#webp-quality) and shrink lossy files at equal visual quality, including transparent edges.
- [Reduce memory during resize](docs/performance-and-size.md) for JPEG, PNG, WebP, AVIF and opt-in HEIC. Report peak memory for full frames separately.
- [Keep fewer rows between Adam7 passes](src/codecs/png-decode.ts) so interlaced PNG crops use less memory.
- [Reduce the component buffers for a single large JPEG 2000 tile](docs/codecs/jpeg2000-codec-support.md) even at full resolution.
- [Read Windows cursors](docs/codecs/ico-codec-support.md#nice-to-have-later) and preserve the point used for clicks.
- [Transform planar YUV](tests/native-precision.test.ts) without converting the planes to interleaved RGB first.
- [Rotate high precision images by arbitrary angles](src/rotate.ts) without reducing the samples to eight bits.
- [Expand encoding and decoding](capabilities/manifest.json) when real files expose a gap. Check AVIF output against independent readers.

<a name="12-animation-editing"></a>
<a name="13-streaming-input-and-output"></a>
<a name="14-bundle-size-and-cold-starts"></a>
<a name="15-comparative-benchmarks"></a>

- [Reverse animations, change frame rate while keeping duration and make sprite sheets](docs/image-pipeline.md#edit-a-range-of-animation-frames). Show the storage or reread cost first.
- [Start writing before an upload ends](docs/image-pipeline.md#resize-without-enlarging-small-uploads-and-write-a-stream) for sequential JPEG and PNG jobs. Today's stream adapters finish reading first.
- [Measure import, setup and the first two operations](docs/performance-and-size.md#package-sizes) so small apps can choose what to load in Node, browsers and edge runtimes.
- [Compare Lambda costs](benchmark/ordinary/README.md) at different memory limits and concurrency levels, including arm64. A managed run needs separate approval.

<a name="1-multiple-outputs-from-one-upload"></a>
<a name="2-file-size-targets"></a>
<a name="3-working-memory-limits"></a>
<a name="4-smart-cropping-and-focal-points"></a>
<a name="5-png-quantization-and-compression"></a>
<a name="8-browser-workers"></a>
<a name="9-raw-pixels-and-canvas"></a>
<a name="10-image-similarity-and-statistics"></a>
<a name="11-static-svg-rasterization"></a>

Already available are [shared outputs](docs/image-pipeline.md#make-several-sizes-from-one-upload),
[byte targets](docs/image-pipeline.md#fit-a-file-under-a-byte-limit), [JPEG memory limits](docs/image-pipeline.md#limit-jpeg-working-memory),
[smart crops](docs/image-pipeline.md#pick-a-crop-or-trim-transparent-borders), [PNG quantization](docs/image-pipeline.md#compare-png-filters-or-reduce-colors),
[browser workers](docs/browser-support.md#run-a-thumbnail-in-a-web-worker), [raw pixels and Canvas](docs/image-pipeline.md#convert-raw-rgba-bytes-to-png),
[similarity](tests/similarity.test.ts), [statistics](docs/image-pipeline.md#measure-an-image-and-choose-a-threshold)
and [static SVG](docs/image-pipeline.md#convert-a-static-svg-icon-to-png).

## Scientific and geographic files

The [60 targets](docs/purejsimage-scientific-roadmap.md) have [59 initial implementations with external checks](docs/scientific-roadmap-progress.md#checks-by-target).
A check covers the selected samples and file layout. For example, it can establish detector counts while leaving temperature unknown.

- [Verify Direct Electron DE5](docs/scientific-roadmap-progress.md#why-de5-is-open) on an original acquisition so scan and detector axes cannot silently trade places.
- [Check more instruments and acquisition modes](docs/scientific-roadmap-progress.md#further-checks), including a height standard for surfaces and nonuniform scans for virtual detectors.
- [Measure browser reads and viewer behavior](docs/scientific-roadmap-progress.md#browser-checks-on-large-files) on more original files, including multiple resolutions and irregular coordinates.
- [Offer a regular grid for irregular data](docs/purejsimage-scientific-roadmap.md#let-existing-viewers-adopt-the-library) so a viewer can use a binned copy while the source keeps its original coordinates.
- [Measure code and data loaded during detection](docs/purejsimage-scientific-roadmap.md#scale-detection-before-the-registry-crosses-64) for ambiguous, remote and misnamed files.
- [Let people review a raw layout locally](docs/scientific-roadmap-progress.md#further-checks) before saving offsets, axes and sample types for files without a usable header.
- [Report detection, preview, native reads, calibration, selective access and writing separately in CI](docs/purejsimage-scientific-roadmap.md#use-ai-to-turn-real-files-into-regression-tests) so users can check a workflow before downloading data.
- [Verify FLIR temperature](docs/purejsimage-scientific-roadmap.md#9-weather-geophysics-and-thermal-imaging) only where the camera model, calibration and environmental inputs have independent checks.
- [Check a real Sentinel-2 granule with several parts per tile](docs/geo-optical.md#reproduce-the-independent-checks) so satellite crops have an independent check beyond the generated case.
- [Verify a Roman simulation](docs/architecture/application-platform.md#astronomical-image-processing-follow-up) with its instrument metadata and GWCS sky coordinates.
- [Generate HiPS surveys](docs/astronomy-healpix.md#hips-limits) with bounded memory so a large sky map can be published in tiles.

### File layouts that need examples

These proposals depend on files with independent measurements or a user who needs the layout.

- [Use the scientific registry for more ordinary pictures](docs/PUREJSIMAGE_CORE_FORMAT_ROADMAP.md#2-reusable-codec-to-scientific-adapter) when an application needs AVIF, JPEG XL, GIF, HDR, Netpbm, QOI or TGA alongside instrument data.
- [Read more microscope TIFF calibration tags and sidecars](docs/PUREJSIMAGE_CORE_FORMAT_ROADMAP.md#4-tiff-calibration-and-acquisition-profiles) for FEI field of view, TVIPS, JEOL, Hitachi and Tescan.
- [Read more HDF5 groups](docs/PUREJSIMAGE_CORE_FORMAT_ROADMAP.md#d2-object-and-group-graph) where huge, tiny or filtered heap objects or the creation order index matter.
- [Read more compressed arrays](docs/PUREJSIMAGE_CORE_FORMAT_ROADMAP.md#d5-filter-pipeline) when an instrument needs another filter such as LZF.
- [Read H5EBSD maps and additional detector layouts](docs/PUREJSIMAGE_CORE_FORMAT_ROADMAP.md#later-hdf5-dialect-priority) with measured positions and phase labels where available.
- [Read packed Merlin MIB data and Bruker BCF diffraction data](docs/PUREJSIMAGE_CORE_FORMAT_ROADMAP.md#milestone-h-cheap-useful-interchange-formats) when raw words and pattern positions can be checked.
- [Extend OME-Zarr](docs/PUREJSIMAGE_CORE_FORMAT_ROADMAP.md#milestone-g-ome-zarr--ngff) to tables, BloscLZ, Snappy and ZIP profile details when applications need them.

### DICOM images

With [`createDicomSeriesReader`](tests/scientific-dicom-series.test.ts), you supply matching native monochrome slices and the reader sorts them by patient position.
[HTJ2K](docs/htj2k.md), [color](tests/scientific-dicom-color.test.ts) and [display transforms](tests/scientific-dicom-display.test.ts) also have tested profiles.

- [Decode lossless and near-lossless JPEG-LS and other JPEG Lossless predictors](docs/scientific-dicom-roadmap.md#d6-medical-codec-expansion) to open more compressed frames.
- [Read additional native samples](docs/scientific-dicom-roadmap.md#future-native-sample-additions) for 32-bit integers, floating point data and one-bit masks.
- [Group compatible inputs and preserve nonuniform slice positions](docs/scientific-dicom-roadmap.md#d7-explicit-series-composition) with an explicit list of coordinates for stacks that fail the regular grid check.
- [Check presentation LUTs and real world value mappings](docs/scientific-dicom-roadmap.md#deferred-luts) before applying them to displayed or measured values.
- [Show raw and scaled values together](docs/scientific-dicom-roadmap.md#d8-application-integration-and-comparisons) with local frame scrolling and selectable windows for research.
- [Compare metadata, frame selection and scrolling](docs/scientific-dicom-roadmap.md#benchmark-plan) with dicom-parser, Cornerstone and ITK-Wasm so users can judge time, memory and accuracy.

<a name="application-platform-status"></a>

## Application platform

The [alpha platform](docs/application-platform.md) runs saved analysis graphs over selected data.
Threshold and Gaussian blur already use [tile kernels](src/analysis/builtin-dataset-operations.ts).
Resampling and projection also work in TypeScript. The next step lets applications choose how they run.

- [Route resampling through the same tile interface](docs/architecture/application-platform.md#tile-execution-convergence-and-public-entry-organization) so a registered provider can fetch the neighboring samples it needs.
- [Let a provider reduce a stack to a projection](docs/application-platform.md#trusted-custom-operations) while accounting for temporary memory.
- [Try optional WASM operations](docs/architecture/application-platform.md#operations-data-separately-from-execution) when they cut total run time within the same memory limit.

## Integrations

[webpack, Vite and Astro](docs/integration-roadmap.md#build-tools-and-image-services) have packages and consumer tests.
The [core CLI](src/cli/help.ts) already runs from npm. Check real requests and try an example before adding a package.

- [Run in the V8 isolates that agents use as sandboxes](docs/integration-roadmap.md#isolates-for-agents), first in Cloudflare Dynamic Workers. Publish the load time, CPU time and memory.
- [Check the Lab Viewer handoff](docs/inspect-preview-scan.md#science-handoff) with the published dependency, from opening the [original reader groups](docs/PUREJSIMAGE_CORE_FORMAT_ROADMAP.md#milestone-a-existing-raster-compatibility) to taking a calibrated measurement.
- [Convert unsupported instrument files in a separate tool](docs/PUREJSIMAGE_CORE_FORMAT_ROADMAP.md#conversion-escape-hatch) that records the source, selected dataset and calibration.
- [Open AVIF](docs/integration-roadmap.md#formats-and-uploads) and [JPEG XL](docs/integration-roadmap.md#start-with-an-example) in Jimp without WASM if users supply files and accept the bitmap limits.
- [Return a thumbnail under a byte limit from Hono](docs/integration-roadmap.md#formats-and-uploads) on a Worker.
- [Validate Fastify multipart uploads](docs/integration-roadmap.md#formats-and-uploads) before storage, including cancellation and byte limits.
- [Write CLI image bytes to a pipe](docs/integration-roadmap.md#start-with-an-example) without leaving a partial image on failure.
- [Package the React worker hook](examples/react-upload/) across forms if projects keep copying the cancellation and cleanup code.
- [Check the dimensions and bytes of each Eleventy image](docs/integration-roadmap.md#start-with-an-example) before adding it to `srcset`.
- [Serve local images at fixed widths in Next.js](docs/integration-roadmap.md#start-with-an-example) through a loader and a route.
- [Process Multer uploads before storage](docs/integration-roadmap.md#start-with-an-example) if it reduces peak memory.
- [Budget several images in one model request](docs/integration-roadmap.md#start-with-an-example) including base64 overhead, then check that the text stays legible.

### Developer adoption

- [Test the upload, JPEG and raw pixel examples](docs/developer-adoption.md) in clean projects and use feedback to fix the first step that fails.
- [Review search traffic and successful examples over 28 days](docs/developer-adoption.md#baseline-and-measurement) to find missing instructions. Keep images and file names private.

<a name="permanent-foundation-strict-typescript-reference-engine"></a>
<a name="1-harden-the-shared-pipeline"></a>
<a name="2-build-broad-codec-coverage"></a>
<a name="3-complete-the-basic-transform-layer"></a>
<a name="4-make-the-reference-engine-fast-and-measurable"></a>
<a name="5-keep-every-runtime-boundary-explicit"></a>
<a name="reference-engine-maturity-signal"></a>
<a name="invariants-across-every-backend"></a>

## Rules for every implementation

Every codec follows the same durable lifecycle. Start with a first-party TypeScript reference, document its limits
and check real files and hostile inputs. Keep that path fast, single-threaded by default and free of runtime dependencies.
Read only the rows, tiles or regions needed where possible. Check output before comparing speed and peak memory.

<a name="phase-2-optional-rustwasm-codec-acceleration"></a>
<a name="provider-contract"></a>
<a name="ongoing-delivery-order"></a>

The explicitly imported JPEG and PNG accelerators follow the same rules as other WASM providers.
Applications must import and register them. Keep TypeScript as the fallback with the same limits and results.
[Add WASM to more mature codecs](src/accelerator-entries/) when it makes the whole job measurably faster.

<a name="phase-3-optional-webgpu-acceleration-for-large-jobs"></a>
<a name="explicit-opt-in-and-capability-probing"></a>
<a name="selection-is-progressive-not-a-fixed-ranking"></a>
<a name="initial-gpu-scope"></a>
<a name="memory-rules-for-gpu-work"></a>
<a name="runtime-policy"></a>
<a name="delivery-plan"></a>
<a name="phase-3-exit-signal"></a>

## What stays out and why

- [WebGPU](docs/architecture/evidence.md#left-out) stays on hold until a real job runs faster than on the CPU, including setup, transfers and readback, within a measured memory limit. Require explicit import and registration, equivalent results and CPU fallback.
- [HEIF/HEIC](docs/codecs/heif-codec-support.md) stays experimental. Import it only from `purejsimage/codecs/experimental/heic`. MIT grants no third-party patent rights. Users and distributors, including commercial services, must assess their own licensing obligations.
- [A persistent shell session](docs/architecture/evidence.md#what-was-measured) would save little time per agent step. Code can already keep an inspection open.
- [Built-in text recognition, semantic search, a deep zoom app and merging the two engines](docs/architecture/evidence.md#left-out) fall outside the three evidence tasks. Fourier transforms and more camera development wait for a task that needs them.
- [Untrusted extensions](docs/architecture/application-platform.md#extension-trust-boundary) need isolation. Current extensions run as trusted code.
- [Painting, viewport settings, cloud storage and collaboration](docs/architecture/application-platform.md#pr-7-roi-geometry-and-sampling) stay with applications until several clients need the same behavior.
- [Crystal indexing and phase identification](docs/architecture/flagship-scientific-explorer.md#1-product-scope-and-non-goals) require specialist analysis beyond reading detector values.
- [DICOM servers, automatic discovery and diagnostic use](docs/scientific-dicom-roadmap.md#product-boundary) are outside the local research reader.
- [Directory submissions](docs/architecture/evidence.md#decided-on-26-december-2026) are on hold by the maintainer's decision.
