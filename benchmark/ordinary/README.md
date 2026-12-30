# Image jobs in Node.js and the browser

## Quick answer

- Sharp was fastest on all three Node jobs. PureJsImage had the lowest
  peak memory on each job.
- PureJsImage wrote the smallest lossless screenshot at 1,608,884 bytes.
  Sharp finished in 143 ms and PureJsImage took 635 ms.
- Moving the thumbnail to a Web Worker reduced the median longest gap
  in the page timer from 243.2 to 4.4 ms. The JPEG was identical.
- At a visual score of 70, our default WebP files were smaller than Sharp's
  on four of six pictures. At 80 they were 2% to 6% larger on all five
  pictures that reach it.

[Raw Node trials](../results/public/ordinary-jobs.json) ·
[Browser trials](../results/public/browser-thumbnail.json) ·
[WebP quality curves](../results/public/webp-quality.json) ·
[Dithered PNG, Zstd and lossless WebP](codec-changes.md)

The [December 2026 Node.js JPEG study](jpeg-2026/) runs five published
libraries on two encodings of one 12 MP photo. It measures first and third
resizes in separate processes. Its package versions and inputs differ from
the jobs below.

## Reproduce the measurements

Run from the repository root with the Node version in `.nvmrc`, the locked
development packages and the pinned [fixtures](../README.md#corpus).
The browser test uses installed Chrome by default. The run below uses
Playwright's Chrome for Testing and `ps` on Linux. For WebP, build the
[libjxl metric tools](../README.md#encoder-file-size-and-visual-quality)
and set `QUALITY_METRICS_DIR` to the directory containing `ssimulacra2`.

```sh
npm ci
npm run fixtures:prepare
npm run bench:ordinary
npx playwright install --no-shell chromium
npm run bench:browser-thumbnail -- --chrome-for-testing
npm run bench:webp-quality
```

These commands replace the three local reports linked above. They record
versions, hashes and individual trials. PureJsImage ran from the local checkout at
`cb079dea`. The December 16 measurements used Node 26.15.0 on Linux 6.18.64
with an AMD EPYC 9V74 and a four-CPU quota. The Node jobs used Jimp 2.3.1,
ImageScript 4.4.1, Sharp 0.35.5 and image-js 1.7.0.
The machine ran the jobs one at a time. The results describe this host.
Lambda concurrency, memory tiers and cost need a separate run.

## Node jobs

- **Upload** uses a 4000 × 3000 Tundra JPEG. Make a JPEG and a lossy WebP
  at each of 320, 640 and 1280 pixels wide, all at quality 80.
  PureJsImage uses `variants()`. The other engines reuse each resized
  frame for both encoders. Jimp and image-js lack the required WebP encoder.
- **Attachment** uses the same photo. Write a 1600 × 1200 JPEG under a
  450,000-byte ceiling. Try quality 90 first, then 40 if needed, then
  search between them. Each engine gets up to ten attempts including
  checks above the best fit. PureJsImage uses `encodeToSize()`.
- **Screenshot** tiles the pinned workbench screenshot three times along
  each axis and adds transparent edges. Decode and re-encode the
  3840 × 2880 PNG. All 44,236,800 RGBA bytes must match.

| Job | Library | Cold ms | Warm ms (range) | Jobs/s | Peak MiB | Output bytes |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Upload | PureJsImage | 852 | 756 (739 to 801) | 1.32 | 132 | 964,290 |
| Upload | Sharp | 438 | 401 (376 to 419) | 2.49 | 199 | 952,857 |
| Upload | ImageScript | 1456 | 1296 (1081 to 1513) | 0.77 | 327 | 845,703 |
| Upload | jSquash | 3372 | 1848 (1838 to 1910) | 0.54 | 617 | 933,196 |
| Attachment | PureJsImage | 923 | 867 (861 to 930) | 1.15 | 138 | 443,865 |
| Attachment | Sharp | 451 | 316 (298 to 339) | 3.17 | 286 | 446,481 |
| Attachment | Jimp | 3470 | 3249 (3224 to 3440) | 0.31 | 353 | 446,635 |
| Attachment | image-js | 2676 | 2242 (2178 to 2482) | 0.45 | 574 | 446,935 |
| Attachment | ImageScript | 1283 | 1344 (1118 to 1547) | 0.74 | 266 | 447,378 |
| Attachment | jSquash | 6411 | 5145 (5115 to 5167) | 0.19 | 648 | 440,140 |
| Screenshot | PureJsImage | 675 | 635 (604 to 719) | 1.58 | 126 | 1,608,884 |
| Screenshot | Sharp | 179 | 143 (136 to 155) | 7.01 | 148 | 2,368,911 |
| Screenshot | Jimp | 766 | 718 (629 to 1082) | 1.39 | 264 | 5,860,708 |
| Screenshot | image-js | 1207 | 953 (924 to 956) | 1.05 | 378 | 2,532,491 |
| Screenshot | ImageScript | 405 | 281 (264 to 317) | 3.55 | 306 | 2,494,442 |
| Screenshot | jSquash | 375 | 250 (247 to 316) | 3.99 | 239 | 9,041,423 |

Each engine and job gets a fresh Node process with the input in memory.
Cold time includes loading the library and running the first job.
Warm times cover three more jobs. The process requests garbage collection
before each job, outside the timer. Throughput is the reciprocal of median
warm time. Peak RSS is the highest process high-water mark through the last
encode. It includes startup and earlier trials. Linux uses `VmHWM`.

File I/O and validation run outside the timer. Sharp checks every output's
format, dimensions and decoded pixels. For photos the report gives RGB
PSNR against a Sharp Lanczos3 resize. The 18 dB floor catches gross errors.
Different resizers and quality scales can produce different-looking photos.
For a matched-quality comparison, use the WebP table below. A failed run,
wrong output or change of output hash between trials fails the command.

### Screenshot regression

The screenshot took 626 ms in the December 12 run and 736 ms on December 13.
We repeated the screenshot worker with builds of `4baf57a0` and `24e715a3`,
alternating their order across four pairs of fresh processes. Each process
ran one cold and three warm jobs. The medians of the 12 warm jobs per build
were 628 and 736 ms, respectively. Every PNG had the same SHA-256 hash.
This job re-encodes RGBA pixels without the palette or dithering used in
the [indexed PNG test](codec-changes.md).

The CPU profile pointed to adaptive row scoring. We removed the encoder's
wrapper around the shared Paeth predictor and repeated the same test against
`0a12e0b9`. In five alternating pairs of processes, cold job time fell
from 803 to 706 ms. All 15 paired warm jobs ran faster. Median warm time
fell from 736 to 633 ms and median warm peak RSS went from 151 to 153 MiB.
The 1,608,884-byte output matched exactly. The December 16 run on a
different host includes this fix. See [PNG-434](../optimization-log.md#transparent-screenshot-december-13-2026)
for the follow-up across both builds.

## Browser thumbnail

Resize the same JPEG to 800 × 600 with Lanczos3 and encode JPEG at quality
80. The [worker](../../docs/browser-support.md#run-a-thumbnail-in-a-web-worker)
receives a transferred buffer and returns the same bytes as the main thread.
Pica uses browser JPEG decoding and Canvas encoding. jSquash loads its
JPEG and resize WASM modules. Each method runs in a fresh browser.

| Method | Cold ms | Warm ms (range) | Warm timer gap ms | Peak MiB | Bundle bytes | JPEG bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Page | 332.5 | 243.2 (229.1 to 302.6) | 243.2 | 1048 | 231,518 | 142,753 |
| Worker | 339.0 | 237.8 (221.9 to 295.4) | 4.4 | 1060 | 245,568 | 142,753 |
| Pica | 429.5 | 414.9 (244.4 to 538.8) | 115.7 | 1450 | 54,068 | 147,030 |
| jSquash | 1260.1 | 605.0 (547.6 to 694.0) | 605.1 | 1596 | 501,461 | 129,540 |

Chrome for Testing 156.0.8078.4 reported the first worker progress message
after 31.7 ms on the first job and a median of 0.4 ms on reuse. The two
PureJsImage methods had similar warm times.

The first job includes module loading and worker startup. Five more jobs
reuse the page. A 4 ms page timer measures the longest gap between ticks,
including the final partial interval. This shows how long JavaScript had
to wait to run. The worker reports progress when it starts opening the
image. Only the worker provides progress in this comparison.

Bundle bytes include the minified scripts and WASM files used by the demo.
They exclude browser code. The timer starts after the input fetch and ends
when the page has the output bytes. A separate check decodes each JPEG
and compares it with a Sharp resize. Peak RSS sums the Chrome process
tree approximately every 30 ms, including input fetch and validation.
It can miss short peaks and count shared pages several times. It cannot be
compared directly with Node process RSS.

## WebP quality

Estimated bytes at SSIMULACRA2 70, except for the line pattern at 55.
No tested setting reached 70 on the lines. Smaller files are better at
each stated score. Low uses `lowMemory: true`. We measured on December 29,
2026, with Node.js 26.15.1 on an Intel Core i7-10700.

| Input | Default | Default low | Effort 6 | Effort 6 low | Sharp | jSquash |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Tundra | 117,141 | 117,207 | 114,044 | 114,111 | 110,615 | 110,615 |
| Old Faithful | 51,173 | 51,173 | 50,253 | 50,253 | 52,734 | 52,734 |
| Portrait | 111,037 | 111,039 | 111,734 | 111,736 | 119,376 | 119,376 |
| Transparent logo | 5,672 | 5,730 | below 5,552 | below 5,610 | 5,947 | 5,945 |
| Workbench text | 21,017 | 21,023 | 19,922 | 19,928 | 20,780 | 20,780 |
| Thin lines at 55 | 3,652 | 3,720 | 3,621 | 3,687 | 4,010 | 4,010 |

The logo at effort 6 already scores 70 at quality 20, the lowest setting
we tried. At a score of 80 Sharp writes the smallest files:

| Input | Default | Effort 6 | Sharp |
| --- | ---: | ---: | ---: |
| Tundra | 164,939 | 162,255 | 156,308 |
| Old Faithful | 83,836 | 82,947 | 82,526 |
| Portrait | 187,752 | 185,263 | 181,943 |
| Transparent logo | 6,668 | 6,464 | 6,304 |
| Workbench text | 27,182 | 26,859 | 25,958 |

Each encoder gets the same RGBA pixels. We warm once at quality 80 and
measure three encodes at each of 20, 40, 50, 60, 75, 80, 90, 95 and 100.
Sharp decodes every setting. Alpha matched exactly in all 324 cases.
The score compares each image with its input over white. We interpolate
log bytes between adjacent settings that bracket the target score and
take the smallest estimate. These are estimates, so a difference of a few
bytes carries little weight.

The next table shows median milliseconds at quality 80 and peak MiB
through the full sweep, separated by a slash. The timings describe the
same numeric setting. The visual scores at that setting can differ.

| Input | Default | Default low | Effort 6 | Effort 6 low | Sharp | jSquash |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Tundra | 54.1 / 126 | 56.0 / 136 | 134.4 / 138 | 134.6 / 131 | 53.8 / 119 | 111.1 / 112 |
| Old Faithful | 40.1 / 127 | 40.0 / 119 | 88.1 / 125 | 88.0 / 122 | 40.9 / 112 | 87.0 / 108 |
| Portrait | 68.4 / 145 | 70.7 / 128 | 152.5 / 142 | 152.7 / 132 | 72.4 / 121 | 158.8 / 116 |
| Transparent logo | 11.0 / 117 | 10.7 / 114 | 19.8 / 114 | 19.6 / 112 | 19.2 / 101 | 26.7 / 112 |
| Workbench text | 18.4 / 117 | 18.6 / 114 | 41.1 / 128 | 41.9 / 126 | 22.1 / 99 | 44.8 / 104 |
| Thin lines | 7.0 / 112 | 7.3 / 107 | 13.5 / 109 | 15.1 / 108 | 8.7 / 91 | 17.8 / 98 |

The raw report records all timings, output hashes and the process RSS
high-water mark through each setting. Each image and encoder starts in
a fresh process. The process includes the input and runtime. A smaller
YUV buffer may have little effect on total RSS for a small image.
