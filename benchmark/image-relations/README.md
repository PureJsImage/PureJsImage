# Check picture positions

Use Node 26 and the pinned development packages. No files are downloaded. Set `C` to the local
codec corpus root, `S` to the materialized scientific corpus and `D` to an empty work directory.
Use `dev` while changing the matcher. Reserve `held` for the final measurement.

```sh
node benchmark/image-relations/measure.ts "$C" dev 0 2 3
node benchmark/image-relations/scientific.ts "$S" dev
node --expose-gc benchmark/image-relations/cost.ts "$C" other
node benchmark/image-relations/cost.ts "$C" other chrome
```

The last three arguments to `measure.ts` are the first source, the exclusive end and the number of
extra unrelated pairs per source. Run short ranges in separate processes. The columns are source
number, change, answer, maximum corner error divided by the longer side of the whole, maximum
error in pixels, milliseconds, matching area as a fraction of the part, kind and fraction of the
labelled box covered by the reported rectangles. Errors only apply to positive pairs. A miss
has infinite error. Unrelated rows end after the answer.

The split hashes the base name with seed 73119. Remainder zero modulo three is held out.
The source lists use CLIC 2025, gb82-sc, QOI web screenshots and the first 60 CID22 names.
The remaining CID22, KADID and gb82 files give unrelated pictures. Backgrounds and index
distractors come from the same split. The script uses Sharp to make gray test planes up to
960 pixels per side and to make copies. The measured code starts with those decoded samples.
The gray crop uses JPEG quality 45. The simulated 16-bit and float planes differ by an affine
change of units. Scientific files also go through the public reader in `scientific.ts`.

Count a placement only if its maximum error is below 1%. For screenshots and shared pages,
measure the corners of the placed image. The ten ordinary prototype changes exclude
`crop25` and `screen`. Report those two separately, along with the new cases.
`layout` uses a common header and `strips` compares adjacent parts of a picture.
Neither belongs in the unrelated count. A shared region is not proof of common origin.

## Index

Build ten chunks of 500 in the same directory. The query reads the first two chunks and then
all ten. Run it in short ranges as for the pair measurement.

```sh
for start in 0 500 1000 1500 2000 2500 3000 3500 4000 4500
do
  node benchmark/image-relations/index.ts "$C" dev "$D" add "$start" "$((start+500))"
done
node benchmark/image-relations/index.ts "$C" dev "$D" query 0 2
```

Build lines give the total number, number of original files, saved bytes, resident typed array
bytes and elapsed milliseconds including the first lookup. The remaining entries are generated
mosaics. Query lines give the index size, source number, change, rank and milliseconds.
Rank zero means the source missed the first 20. The index stores numeric ids. Keep file names
separately and verify the candidates with `locate`.

## Cost and color

`cost.ts` makes two 4000 by 3000 gray planes. Use `same`, `mirror` and `other` to test full-frame
matches and an unsuccessful search. Each invocation runs once cold and three more times.
Node reports milliseconds, live ArrayBuffer bytes after matching and process peak RSS in KiB
including the fixture maker. The separate allocation pass sums explicit typed array constructors
inside the matcher. It excludes the two inputs, decoder and JavaScript objects.
The browser uses the same matcher and input bytes. All requests are handled by the test.

`color.ts` prints 1000 seeded rows of two Lab triples and the calculated CIEDE2000 difference.
Compare the last column with scikit-image's `deltaE_ciede2000` on the first and second triples.

## Measurement on 22 December 2026

I looked at five development batches of pair results, including partial progress, and two
diagnostic samples of three and four sources. The final development batch covered all 92 sources.
I compared two versions of the voting rule on the same 40 development sources, indices 0–9,
24–33, 47–56 and 72–81. I used development photos separately for timing, reader and comparison
checks. I ran the held-out evaluation once after freezing the matcher and the voting rule.
The prototype had already used CLIC and the screenshots. The 60 additional CID22 query sources
extend the test beyond that earlier set.

| Change | Development within 1% | Held out within 1% |
| --- | ---: | ---: |
| Half size | 91/92 | 54/54 |
| Quarter size | 89/92 | 54/54 |
| Brightness and contrast | 89/92 | 52/54 |
| Covered | 92/92 | 54/54 |
| Crop 80% | 92/92 | 54/54 |
| Crop 50% | 91/92 | 54/54 |
| Gray crop | 90/92 | 54/54 |
| Mirror | 92/92 | 54/54 |
| Turn 7 degrees | 92/92 | 54/54 |
| Turn 90 degrees | 92/92 | 54/54 |
| Crop 25% | 84/92 | 50/54 |
| Screenshot | 84/92 | 51/54 |
| Crop, turn and JPEG quality 40 | 92/92 | 54/54 |
| Stretch | 92/92 | 54/54 |
| Perspective | 63/92 | 36/54 |
| Frame | 91/92 | 54/54 |
| Blur, noise, inverse, uint16, float, each | 92/92 | 54/54 |
| Shared photo on different pages | 85/92 | 47/54 |

The ten ordinary prototype changes reached 538/540. Adding the eight individual stress cases
including perspective gives 952/972 (97.94%), below 98%. Of 48 shared pages reported as matches,
all were marked shared. The reported regions covered 85.7% of the known photo on average among
these 48. One placement missed the 1% cutoff and six pairs were missed entirely.

The unrelated results were 0/276 in development and 2/1080 held out, above the limit of one
per thousand. Separately, 1/54 pairs with a common header and 3/54 adjacent strips returned
a shared match. Plain images and periodic patterns had no positive answers. The eight adjacent
ScanImage exposures returned no match. One Micro-Manager channel pair and one time pair were
unclear. No independent same-place or burst labels were available for the photos.

| Index size | Original files | Resident bytes | Saved bytes | Half crop | Quarter crop | Screenshot |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1000 | 282 | 71381876 | 19152248 | 39/40 | 37/40 | 37/40 |
| 5000 | 282 | 336600168 | 97189628 | 39/40 | 34/40 | 36/40 |
| 1000 | 160 | 72128652 | 19371888 | 54/54 | 51/54 | 52/54 |
| 5000 | 160 | 337415964 | 97429568 | 54/54 | 51/54 | 50/54 |

The last two rows are held out. Mean query times for the three changes in order were
262, 125 and 381 ms at 1000 and 313, 187 and 434 ms at 5000 under shared load.
The original file count limits what this says about a collection of unrelated photos.

On two decoded 12-megapixel gray inputs the three timing cases took 147–477 ms in Node and
112–348 ms in Chrome. The largest sum of explicitly constructed typed arrays was 16,201,970
bytes plus 24,000,000 bytes of input. Peak process RSS including fixture creation reached
230,768 KiB. These timings cover three cases on one machine. They do not bound the time of
all pairs. For 1000 seeded Lab pairs the maximum absolute difference from scikit-image was
1.28 × 10⁻¹³.
