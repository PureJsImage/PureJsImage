# PNG resize to 800 pixels

The input is a byte array. Run `convert(input, { format: 'png', width: 800 })` and repeat
with a sink that drains every write. Compare the SHA-256 of the complete file within
each runtime. The compressor can differ between runtimes.

## Sources

The first four paths are relative to `PureJsImage-corpus/.cache/materialized/ordinary`.
Use ImageMagick 7.1.2-18 Q16 for the three conversions below. The screenshots come
from `codec-corpus/gb82-sc`. No fixtures are stored here.

- **rgb** is [Tundra](https://live.staticflickr.com/4853/31354285547_90629ea22f_o.jpg)
  by Janet Prevey, Pacific Northwest Research Station, USDA Forest Service, public domain.
  The JPEG has 4,768,216 bytes and SHA-256 `af55711534d744a385a805d7c0ff20c7e32c19f9fb886b468b078af24ddb8ab6`.
- **web** is the [POV-Ray source code demonstration](https://www.gstatic.com/webp/gallery3/3_webp_a.webp)
  from the WebP gallery, [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/).
  The WebP has 52,872 bytes and SHA-256 `3007986171ba049ea85169be273750e85c4b55893d8cdc481ce11aa58dbbc734`.
  We enlarged it from 800 by 600 and kept the alpha channel.
- **small** is `jxl-conformance/bicycles/ref.png` unchanged. **rgba** is an enlarged
  control from `jxl-conformance/alpha-nonpremultiplied/ref.png`. Both are CC0 from
  [libjxl conformance](https://github.com/libjxl/conformance). The latter source has
  14,008 bytes and SHA-256 `6f0d6c2b39f4310893b89c4459637d23fd6480711ea54dfa1ac7b6beedf6f1ba`.
- **wiki** and **gui** are `codec_wiki.png` and `gui.png` unchanged, CC0 under the gb82-sc license.

```sh
magick -limit thread 2 migrated/tundra-4000x3000/tundra-4000x3000.jpg -strip PNG24:"$TMPDIR/rgb.png"
magick -limit thread 2 migrated/webp-lossy-alpha-800x600/webp-lossy-alpha-800x600.webp -resize 4000x3000 -strip PNG32:"$TMPDIR/web.png"
magick -limit thread 2 jxl-conformance/alpha-nonpremultiplied/ref.png -resize 3600x3600 -strip PNG32:"$TMPDIR/rgba.png"
```

| Input | Pixels | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| rgb | 4000x3000 | 21431235 | 1951e8513fd5186bf555fb44f46335febf0fc67347b95076e52ebfd4c32258ba |
| web | 4000x3000 | 2840380 | bab362fa0ffca120d804fa4a91e29c2144996ce958367bc30bf4bc7ca03e58db |
| small | 1024x631 | 899234 | 6181db5095602d6cb1843b3746bf16fce2eedcacda9073b47977b9c36d1f9493 |
| rgba | 3600x3600 | 60349 | 042c043c3059f31c6d3a96b76cc2c15778bbaa8bca22546a2241aaadbc6ea7fc |
| wiki | 2560x1664 | 197711 | 19c10346e6fed9f7af6b1f956bc38cad9edaa99ecd3844cc9fa1389741caf840 |
| gui | 1356x1132 | 75534 | 56e9e6c763f89b225a5a631ce01db6b02b6932074ce359a02f69eec1c92b7d43 |

## Output controls

The base is `f3673534d`. The comparison applied the PNG changes from `3fa83e18a`
and `a35a0848d` to that base, before taking in other workers' changes.
Bundle `src/convert/node.ts` and `src/convert/index.ts` from the
checkout with esbuild, `--bundle --format=esm --target=es2023` and platform `node` and
`browser` respectively. Check the metafile for `src/codecs/png-decode.ts`. Both builds
used the local 0.32.0 sources. Neither bundled the installed 0.31.0 package.
The table uses Node 26.15.1 for both targets except where marked Chrome.
One import of the bundled module took 56 and 52 ms for Node, 54 and 45 ms for the
browser target hosted in Node, base then change. The budget helper is separate
from these ordinary builds. These single startup samples establish no trend.

| Input | Target | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| rgb | node | 1019524 | 53f249d9da4ea3ee0bd84c5406882385b5dd1bd8f3f5bc5efe1fefd06e108382 |
| rgb | browser | 1022691 | fa4dcaf1f61280e8b7a2d6fd739ac28e546cf9f92ef0ca9dec3d262c939d112b |
| web | node | 285884 | dc940e2eed8906499a90b7b6b29a49f4fa86a4fb54c420ded106e6cc87862d3a |
| web | browser | 285884 | dc940e2eed8906499a90b7b6b29a49f4fa86a4fb54c420ded106e6cc87862d3a |
| web | Chrome | 285836 | 7d9c81619d9c8267a81f1a484ee99380bf6da7dfd3d26103cc2e150c145146d2 |
| small | node | 699225 | e920d32e5d1faec547e888893d7ab1601743409a7f6ff3013c11391023d86f6d |
| small | browser | 658645 | 994ea6e3c001cf1389e183a025617179b7938bdd278a581b8ba40203b8898c6d |
| rgba | node | 10680 | 3b2d5984579b4db40b0b63cf58e3958f76eecc8b37012bca33ad3225c56295ed |
| rgba | browser | 10680 | 3b2d5984579b4db40b0b63cf58e3958f76eecc8b37012bca33ad3225c56295ed |
| wiki | node | 85644 | d738ba5bf7f30010a7b2773deee1e615373979430efdebd2257648428b85af6b |
| wiki | Chrome | 79837 | a8a1764ca8ff58e960652e1abea4446361d4bdf17cdb9e86055d452e0d1050d5 |
| gui | node | 54178 | 3919777b4a2f03ff8c149ca9b1ae8e937028bfd3c495a385b9071570f0f3a9d3 |
| gui | Chrome | 54166 | 5d51c915b8c5d0360bcaa6ecd8daf15b5836b0a2eb96893407382cd0ea7dfe95 |

## Costs in the unchanged code

1. For highly compressed images a single 64 KiB write can inflate to several MiB
   before the reader runs. Chrome queued nearly the whole transparent control.
   Node's explicit PNG inflater already drains writes. The portable conversion
   path uses DecompressionStream even when Node hosts it.
2. Unfiltering and shrinking dominate the JavaScript pixel work. In a Node CPU
   profile over four RGB conversions, unfiltering and Paeth had 185 and 161
   samples, box shrink 115 and CRC 77. On web, box shrink had 293 samples,
   unfiltering 176 and Paeth 130. A CPU profile misses work in native zlib threads.
3. No full source bitmap or expansion of plain RGB to RGBA was present. The two
   scanlines use 12,001 bytes each for rgb and 16,001 for web. A decoded band
   holds five RGB rows or four RGBA rows. Each image crosses two row copies
   totaling 72 or 96 million bytes. Exact box shrink produces 1000 by 750 pixels
   in bands of 32 rows. The float row cache and accumulator used nine rows of
   9,600 or 12,800 bytes. The Lanczos indices, weights and paired weights also
   stay live. The PNG writer tries indexed output alongside truecolor. It can
   also try RGB on opaque RGBA. A draining sink still needs candidate storage.
   A collector can hold both chunks and the joined file.
4. A counting source saw 160 reads of 41,878,467 bytes for rgb and 18 reads of
   4,675,388 bytes for web. Of these, 20,447,232 and 1,835,008 bytes were read
   again. Small had four reads, wiki one, with no repeats. Counts were identical
   before and after on both targets. The metadata scan and outer cache are shared
   conversion code. Changing those reads was outside the PNG experiment.

### Allocation samples

In separate Node processes, wrap typed array constructors and count unique
nonempty backing buffers after import. Exclude caller storage. Sum live buffers
through weak references after explicit GC every 20 ms and at return. Count bytes
passed to Uint8Array.set separately. This misses short lifetimes, native
allocations and some factory methods. The first three counts were unchanged.
RSS is the process high water mark after one cold and two warm conversions in
a separate process without wrappers. Times are baseline medians of the two
warm runs, in ms. CPU sums user and system time. The host was Linux x64 with an Intel i7-10700.
Other work ran on it, so timings are only useful for finding large costs.

| Input | Target | Output | Buffers | Allocated B | Set B | Live base B | Live new B | CPU | Wall | RSS base / new MiB |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| web | node | sink | 238 | 8623070 | 102322883 | 1970112 | 2000512 | 654.0 | 406.7 | 124.0 / 123.2 |
| web | node | collect | 371 | 9194838 | 102608767 | 2137842 | 2219111 | 561.3 | 335.7 | 130.4 / 123.7 |
| web | browser | sink | 257 | 10543670 | 102322883 | 1970144 | 1898080 | 628.4 | 427.9 | 126.6 / 124.3 |
| web | browser | collect | 390 | 11115438 | 102608767 | 2240306 | 2216249 | 579.0 | 387.6 | 127.0 / 126.5 |
| rgb | node | sink | 677 | 26059043 | 115433980 | 1579771 | 1602571 | 560.7 | 352.2 | 162.2 / 150.2 |
| rgb | node | collect | 1014 | 28098091 | 116453504 | 2520984 | 2682899 | 666.2 | 510.6 | 153.4 / 149.5 |
| rgb | browser | sink | 696 | 27499643 | 115433980 | 1579803 | 1723310 | 593.1 | 367.6 | 150.4 / 154.5 |
| rgb | browser | collect | 1033 | 29545025 | 116456671 | 2693921 | 2496350 | 522.5 | 330.3 | 154.5 / 153.1 |
| rgba | node | sink | 113 | 6085086 | 104249757 | 1230864 | 1230864 | 363.9 | 238.8 | 128.0 / 132.6 |
| rgba | node | collect | 130 | 6106446 | 104260437 | 1230911 | 1245311 | 374.4 | 242.0 | 133.0 / 130.6 |
| rgba | browser | sink | 138 | 8645886 | 104249757 | 1230896 | 1230896 | 412.1 | 274.0 | 132.2 / 130.8 |
| rgba | browser | collect | 155 | 8667246 | 104260437 | 1230943 | 1230943 | 383.1 | 282.2 | 131.6 / 115.9 |
| small | node | sink | 291 | 4796240 | 6149684 | 1668047 | 1668047 | 83.2 | 53.7 | 109.1 / 108.2 |
| small | node | collect | 540 | 6194690 | 6848909 | 2242474 | 2242474 | 92.2 | 58.5 | 109.9 / 110.7 |
| small | browser | sink | 301 | 5979909 | 6149684 | 1597423 | 1597423 | 156.9 | 118.9 | 108.0 / 109.3 |
| small | browser | collect | 542 | 7297199 | 6808329 | 2134095 | 2089481 | 168.6 | 122.5 | 108.4 / 109.4 |

## Experiments

- **PNG-491**. Smaller batches during IDAT assembly reduced the sampled Chrome
  peak on wiki. Discarded because they changed when the reader checked a CRC.
- **PNG-492**. Split an existing batch into 4 KiB views instead. Chrome used
  about 49% less peak backing storage on rgba. Wall time rose about 6%.
- **PNG-493**. Skip an Up or Paeth row after checking all residuals for zero.
  Dropped after slower Node runs on rgba in nine of nine pairs, median +10.7%.
- **PNG-494**. Keep 8 KiB views for web inflation when the scanlines total
  at least 4 MiB and at least eight times the file size. Other jobs keep their
  input batches. Reuse the existing snapshot and CRC checks.
- **PNG-495**. Tested 16 KiB views. The sampled live peak fell 72% on wiki and
  23% on web. Node time was noisy with both sizes. Kept 8 KiB for lower peaks.

### Paired checks

Six pairs per row. Run base, change, change, base three times. Values are median,
median absolute deviation, interquartile range and coefficient of variation
(percent), in that order. The delta is the median of paired percentage changes.

In Chrome 159, load the input and bundle first. After GC, take a baseline of
`Runtime.getHeapUsage().backingStorageSize` through the DevTools protocol.
After the first stream read and every 96 reads thereafter, force GC, pause the
reader and record the largest increase in backing storage in bytes. This samples
live storage including queued output. It cannot measure native zlib windows or
prove a process memory bound. Timing runs use a separate browser without the
reader hook. The Node runs use a fresh process per build and average two warm
conversions after a cold call. Wall and CPU times are in ms.

| Metric | Job | Base | Change | Delta % | Lower in 6 |
| --- | --- | --- | --- | ---: | ---: |
| Chrome bytes | wiki sink | 8251743.5/212090.5/424181.0/2.6 | 1832690.0/212084.0/424168.0/11.6 | -77.84 | 6 |
| Chrome bytes | wiki collect | 8078920.0/0.0/0.0/0.0 | 1659873.0/0.0/0.0/0.0 | -79.45 | 6 |
| Chrome bytes | web sink | 4302697.0/65660.0/131320.0/1.5 | 3014891.0/65660.0/131320.0/2.2 | -29.94 | 6 |
| Chrome bytes | web collect | 4237037.0/0.0/0.0/0.0 | 2949231.0/0.0/0.0/0.0 | -30.39 | 6 |
| Chrome bytes | rgba sink | 52424634.0/33930.0/67860.0/0.1 | 7445972.0/33930.0/67860.0/0.5 | -85.8 | 6 |
| Chrome bytes | rgba collect | 52390704.0/0.0/0.0/0.0 | 7412042.0/0.0/0.0/0.0 | -85.85 | 6 |
| Chrome wall | wiki collect | 105.8/20.0/42.4/29.9 | 82.9/31.2/60.6/36.4 | -6.4 | 4 |
| Chrome wall | gui collect | 126.7/32.5/57.5/26.2 | 109.6/16.7/37.8/25.3 | -24.11 | 5 |
| Chrome wall | rgba collect | 257.2/25.8/96.8/32.2 | 237.9/5.0/30.5/42.7 | 0.67 | 3 |
| Chrome wall | web collect | 323.5/47.7/93.8/27.2 | 296.3/26.4/85.4/31.0 | -1.87 | 3 |
| Chrome wall | small collect | 119.2/7.7/34.3/17.1 | 107.3/5.0/20.6/29.0 | -4.6 | 4 |
| Node CPU | wiki collect | 137.4/9.5/16.0/9.5 | 144.0/7.4/21.7/12.7 | 10.44 | 1 |
| Node CPU | small collect | 121.2/10.8/19.2/10.2 | 116.5/16.5/30.1/15.8 | 1.9 | 3 |
| Node CPU | web collect | 593.8/12.4/21.3/7.7 | 573.9/21.1/146.4/15.3 | 2.73 | 2 |
| Node wall | wiki collect | 74.4/4.7/10.0/11.9 | 81.8/9.9/18.8/17.1 | 13.1 | 1 |
| Node wall | small collect | 83.7/7.2/11.5/9.6 | 80.1/12.3/20.5/15.2 | 1.85 | 3 |
| Node wall | web collect | 361.8/6.9/11.2/10.0 | 334.7/13.5/140.0/40.9 | -0.3 | 3 |

Without forced collection during conversion, polling backing storage every
4 ms showed 56.10 to 34.47 MB on rgba. On wiki and web this measure varied
with garbage collection and showed no reliable gain. A separate 15-pair
alternating run in one Node process gave CPU deltas of -4.8% on wiki, -3.4%
on web and -8.4% on small. The fresh processes showed a possible cost on wiki.
Repeat timings on a quiet host before drawing conclusions about speed.

## CPU time for a 1024 px JPEG and a 384 px PNG

These local checks use the Node workflow in `benchmark/aws-lambda/png.ts`.
For PNG output, call its `resize.ts` helper with `resizeWidth: 384` and
`output: 'png'`. Both calls include opening the byte array, resizing and
collecting the encoded file. JPEG uses quality 80 and a white background.
PNG uses compression level 6. Other jobs ran on the same host. These numbers
help locate costs. They do not predict Lambda times.

The base was `594f2dfa1`. Bundle the two calls with esbuild for Node, ESM,
target ES2023 and the root tsconfig. Check the input list for `src/resize.ts`,
`src/codecs/png-decode.ts` and the two Lambda files. Use the gradient from
the corpus manifest (SHA-256 starts with `3cb67d0ce361`), rgb and web above.
For the other two inputs, start in `codec-corpus/gb82-sc`. Sample the existing
screenshots with ImageMagick 7.1.2-18. The 4K version is opaque RGBA.
The palette version keeps hard edges at five times the original dimensions.

```sh
magick -limit thread 2 codec_wiki.png -sample '3840x2160!' -alpha set -strip PNG32:"$TMPDIR/screen.png"
magick -limit thread 2 windows95.png -sample 3200x2400 -strip PNG8:"$TMPDIR/palette.png"
```

The screen and palette SHA-256 prefixes are `a62ccb7a7cc5` and `01153f8ba9ea`.
Profile the second call in each of ten fresh Node 26.15.1 processes with
a 300 microsecond sampling interval. The main thread spent 1,723 samples in
the box accumulators and direct RGB pairs, 1,785 in unfilter, Paeth and Up,
399 in the vertical group and 274 in the paired RGBA filter. The profiler
misses native work on other threads. For comparisons, sum user and system
time from `process.cpuUsage()` around each complete call.

### Rejected changes

The first checks alternated calls in one process after a warmup per build.
Percentages are medians of the paired changes in CPU time. Positive means
slower. All complete files matched.

- **PNG-496**. Signed RGBA word reads in `src/resize.ts`, five pairs.
  Gradient JPEG took 2.7% less CPU. Screen JPEG took 1.5% more and web PNG
  took 0.9% more.
- **PNG-497**. Unrolled 2x2 RGBA boxes read four packed words. In seven
  pairs, gradient, screen and web JPEG took 14.8%, 23.8% and 27.1% less CPU.
  The JPEG XL tools reached 1,252,400 bytes, 400 over their limit.
- **PNG-498**. In `src/codecs/png-decode.ts`, a single Paeth loop using
  DataView took 7.8% more CPU on rgb PNG in five pairs. Calling a helper
  per channel cost 9.9% more in five pairs. Keeping left and corner samples
  in locals in a shared RGB and RGBA loop cost 12.0% more in seven pairs.
  Keep the separate predictors.
- **PNG-499**. Sharing the box output loop and iterating over the three
  colors brought the tools to 1,252,135 bytes. Sharing RGB sums as well
  brought them to 1,251,947. A smaller version still used 350,078 gzip
  bytes in the one-file app. It also bypassed registered RGBA box sessions.
  The scalar and SIMD tests counted 22 row additions instead of 160.
- **PNG-500**. Reading RGBA bytes directly and looping over the three RGB
  channels in both integer accumulators fit the size limits. A separate
  4000 by 1200 RGB check found 6.2% more CPU for 4x reduction in five-row
  blocks and 12.0% more for 2x in single rows (15 pairs). Keep those RGB
  loops unrolled. A second helper for four samples and shared DataViews
  left the 8x case 3.8% slower in five-row blocks.

### PNG-501, complete RGBA pairs

Read the four alpha bytes first. Sum each color times its alpha across both
rows and multiply by the reciprocal of total alpha. Keep that multiplication.
For two red samples of 1 and 2 with alpha 49 each and two transparent samples,
`147 * (1 / 98)` rounds to 1. Dividing 147 by 98 would round to 2.
Use the existing accumulator for split rows and registered RGBA box sessions.
Share the RGB pair sum, keep its callers unrolled and step through RGB bytes
in groups of three for larger reductions. This version used 349,988 gzip bytes
in the one-file app and 1,251,800 bytes in the JPEG XL tools.

Run the base and change at the same module path. Alternate which runs first.
Use a fresh process for each trial, one logical CPU and no Node compile cache.
Read the file once with `readFileSync` as in `benchmark/aws-lambda/local-handler.ts`.
For nine warm pairs, collect garbage after the first call and time the second.
For seven cold pairs, make just one call. Check each file against the base
outside the timer. Peak RSS is the process high water mark through the call.
The warm peak includes the first call. Each cell gives base / change.

Times are medians in ms. J means JPEG and P means PNG. The change column
is the median of the warm CPU percentage changes within pairs. It can
differ from the change between the two medians. Hashes are the first
12 hexadecimal digits of the output SHA-256.

| Input | Warm CPU | Change % | Warm wall | Cold CPU | Cold wall | Warm peak MiB | Cold peak MiB | SHA-256 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| gradient J | 639.0/516.1 | -12.5 | 639.3/516.1 | 655.2/590.9 | 654.5/589.2 | 108.2/108.4 | 106.4/106.6 | a9ba0567f97f |
| gradient P | 385.5/426.8 | 12.0 | 385.4/426.8 | 546.0/460.0 | 549.4/458.0 | 108.3/108.4 | 108.0/107.9 | 510fa3df162f |
| screen J | 274.6/247.3 | -17.8 | 274.6/247.8 | 430.4/338.3 | 429.6/335.6 | 100.5/101.3 | 99.2/100.1 | 106b4c081466 |
| screen P | 265.6/256.4 | -6.6 | 269.9/259.8 | 263.0/253.7 | 261.6/252.0 | 101.9/99.5 | 98.7/98.9 | 71833c170717 |
| web J | 395.8/341.8 | -13.6 | 395.7/341.8 | 525.0/427.5 | 523.6/426.1 | 103.0/103.7 | 102.6/102.8 | 94c2a718d9c7 |
| web P | 352.8/333.1 | -4.8 | 352.8/333.8 | 398.4/371.3 | 396.7/369.8 | 105.4/105.6 | 104.4/103.6 | c0d083348b07 |
| rgb J | 482.3/473.0 | -8.9 | 482.3/473.0 | 736.7/696.2 | 737.8/710.9 | 116.7/116.8 | 115.4/115.3 | d05616192599 |
| rgb P | 435.9/403.4 | -1.9 | 436.0/405.7 | 498.9/454.7 | 496.2/453.3 | 119.1/119.3 | 118.5/118.7 | 7b47fccebdb5 |
| palette J | 216.8/218.9 | 0.6 | 216.8/220.7 | 260.2/220.9 | 258.8/218.9 | 93.1/92.7 | 91.7/91.6 | 2f10896cf713 |
| palette P | 88.9/88.9 | -1.9 | 88.9/88.9 | 153.9/158.3 | 152.3/156.6 | 92.6/93.0 | 90.9/90.4 | 7645279abe91 |

The next table gives warm CPU median, median absolute deviation and
interquartile range in ms, followed by the coefficient of variation in
percent. Counts are out of nine warm pairs and seven cold pairs.

| Input | Base | Change | Warm CPU % | Faster warm | Higher warm peak | Cold CPU % | Higher cold peak |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| gradient J | 639.0/92.2/192.7/21.8 | 516.1/48.7/148.5/16.4 | -12.5 | 8 | 6 | -14.1 | 5 |
| gradient P | 385.5/29.1/57.6/9.9 | 426.8/61.1/101.1/15.0 | 12.0 | 2 | 5 | -6.2 | 1 |
| screen J | 274.6/47.7/95.9/19.2 | 247.3/21.6/38.5/12.3 | -17.8 | 7 | 7 | -18.5 | 7 |
| screen P | 265.6/66.5/120.4/27.6 | 256.4/24.0/59.1/18.1 | -6.6 | 6 | 5 | 1.4 | 3 |
| web J | 395.8/10.4/18.8/10.5 | 341.8/44.6/138.9/21.7 | -13.6 | 6 | 6 | -20.8 | 5 |
| web P | 352.8/56.5/79.1/20.4 | 333.1/65.7/117.1/22.4 | -4.8 | 5 | 4 | -4.6 | 1 |
| rgb J | 482.3/68.4/131.4/23.9 | 473.0/77.3/107.0/18.3 | -8.9 | 6 | 6 | -7.5 | 3 |
| rgb P | 435.9/81.9/156.6/22.0 | 403.4/84.5/206.1/23.2 | -1.9 | 6 | 6 | -2.0 | 4 |
| palette J | 216.8/10.3/20.4/14.1 | 218.9/6.3/28.2/20.3 | 0.6 | 4 | 2 | -4.4 | 4 |
| palette P | 88.9/3.8/7.3/20.0 | 88.9/8.3/17.6/19.9 | -1.9 | 5 | 6 | 6.5 | 1 |

**Rejected.** The JPEG jobs with RGBA input used less CPU, but the 4K
screenshot used more peak RSS in seven of seven cold pairs and seven of
nine warm pairs. The median increase was 0.9 MiB cold and 0.8 MiB warm.
The shortcut added no pixel buffer. These measurements cannot explain
the change in process memory. Gradient PNG took 12.0% more CPU warm and
palette PNG took 6.5% more cold. The times varied widely. In a separate
11-pair run with a copied Uint8Array, gradient PNG took 1.4% less CPU warm.
The cold screenshot peak still rose in nine of those eleven pairs.
Repeat on an idle host before reconsidering the shortcut.

All ten outputs matched byte for byte. The change also matched the base
on 3,000 random resize cases in Node and 300 each in Chrome, Firefox and
WebKit. Forty generated RGBA files gave matching JPEG and PNG outputs.
Truncating the file or damaging its IDAT checksum gave the same errors.

For the 12 MP gradient to JPEG, the warm wall medians correspond to 18.8
and 23.3 million input pixels per second. ImageMagick confirmed every
output format and dimension. The 4K screenshot gave 1024 by 576 and
384 by 216. The other four inputs gave 1024 by 768 and 384 by 288.
