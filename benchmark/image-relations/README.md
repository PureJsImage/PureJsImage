# Check `locate`, `findCopies`, `compare` and `openView`

One command asks the four functions the same questions every time and compares the answers with
`expected.json`. It fails when a number got worse. The report has every miss with the names of the
pictures and the change.

```sh
node benchmark/image-relations/check.ts
```

| Option | Use |
| --- | --- |
| `--only locate,copies` | Only some of the parts `locate`, `copies`, `compare` and `view` |
| `--jobs 4` | Number of processes |
| `--quick` | About a tenth of the questions. It has its own numbers in `expected.json` |
| `--write` | Record the numbers of this run in `expected.json` |
| `--corpus DIR`, `--files DIR` | Folders with the pictures, see below |
| `--out FILE` | The report. The default is `.tmp/image-relations/report.json` |

With 4 processes the whole check takes about 7 minutes and up to 3 GB of memory, and `--quick` about
40 seconds. A [workflow](../../.github/workflows/image-relations.yml) runs it on Wednesdays and by
hand. It never runs for a pull request.

## Get the pictures

The check needs Node 26, `npm ci` and two sets of public pictures. It compares their SHA-256 hashes
before it starts.

```sh
git clone --filter=blob:none --no-checkout https://github.com/imazen/codec-corpus .tmp/image-relations/codec-corpus
cd .tmp/image-relations/codec-corpus
git sparse-checkout set CID22 clic2025 gb82 gb82-sc kadid10k qoi-benchmark
git checkout 28205bbc5cf40364d012c462240ba28143373d67
cd ../../..
node benchmark/image-relations/check/fetch.ts
```

The first set has 442 photos and screenshots. `fetch.ts` downloads the second set: 102 files, 225 MB.
They are scanned books, photos of paintings, raw photos and maps from Wikimedia Commons, the
Art Institute of Chicago, USGS, NIST, NASA, the University of Cambridge and the HDR+ dataset.
[`check/sources.json`](check/sources.json) has the address, hash, author and license of each file.

## Current numbers

| Question | Right | Wrong | Set aside: right | Wrong |
| --- | ---: | ---: | ---: | ---: |
| locate, crop of a quarter of each side | 12 of 16 | 1 | 10 of 13 | 2 |
| locate, different paintings | 48 of 48 | 0 | 32 of 32 | 0 |
| locate, other changes | 288 of 288 | 0 | 234 of 234 | 0 |
| locate, other pictures | 64 of 64 | 0 | 52 of 52 | 0 |
| locate, perspective | 16 of 16 | 0 | 13 of 13 | 0 |
| locate, photo that two pages share | 16 of 16 | 0 | 11 of 13 | 1 |
| locate, picture on a screenshot | 16 of 16 | 0 | 12 of 13 | 0 |
| locate, plain pictures and checkerboards | 35 of 37 | 2 | 26 of 26 | 0 |
| locate, two neighboring halves of a picture | 16 of 16 | 0 | 11 of 13 | 2 |
| locate, two photos of one painting | 27 of 27 | 0 | 16 of 16 | 0 |
| locate, versions of one motif are no copies | 8 of 8 | 0 | 5 of 5 | 0 |
| copies, 200 among 1,000 photos | 118 of 120 | 0 | 78 of 80 | 0 |
| copies, a picture that is not there | 5 of 5 | 0 | 1 of 1 | 0 |
| copies, another shot is no copy | 9 of 14 | 5 | 7 of 7 | 0 |
| copies, ten versions of a crop | 30 of 30 | 0 | 10 of 10 | 0 |
| copies, ten versions of a whole photo | 30 of 30 | 0 | 10 of 10 | 0 |
| copies, the same shot changed in the same ways | 8 of 12 | 0 | 5 of 6 | 0 |
| copies, two photos of one painting linked | 27 of 27 | 0 | 16 of 16 | 0 |
| compare, clean screenshots: changes | 300 of 300 | 0 | 200 of 200 | 0 |
| compare, clean screenshots: nothing changed | 60 of 60 | 0 | 40 of 40 | 0 |
| compare, saved again: changes | 696 of 750 | 13 | 231 of 250 | 0 |
| compare, saved again: nothing changed | 143 of 150 | 17 | 49 of 50 | 3 |
| compare, scans and edits of other pictures: changes | 21 of 27 | 15 | 33 of 38 | 0 |
| compare, scans and edits of other pictures: nothing changed | 6 of 8 | 2 | 5 of 7 | 4 |
| compare, scans of a page: changes | 50 of 56 | 0 | 24 of 31 | 1 |
| compare, scans of a page: nothing changed | 4 of 4 | 0 | 5 of 5 | 0 |
| view, codes in a zoom | 30 of 30 | 0 | 15 of 15 | 0 |
| view, codes in the overview | 40 of 40 | 0 | 19 of 20 | 0 |
| view, positions within 1% | 140 of 140 | 0 | 70 of 70 | 0 |
| view, sizes named in hidden | 10 of 10 | 0 | 5 of 5 | 0 |
| view, small marks in the overview | 70 of 70 | 0 | 34 of 35 | 0 |

"Right" counts the questions with the expected answer. "Wrong" counts answers that nobody asked for:
a wrong position, two different pictures called a match, or a changed place where nothing changed.

One third of the sources is set aside by a hash of the file name. When you change the code, use the
misses of the other sources, and look only at the numbers of this third. Earlier work has already
used many of these pictures, so this third is no fresh test today. It helps to judge later changes.

The misses with the clearest pattern:

- A resized or cropped copy of a second shot is linked with the first shot. The same two photos stay
  apart at full size.
- A photo pasted at a quarter of the width of a page is not linked with the original in any of the
  three pairs. Turned by 90 degrees and larger, it is missed in two of three.
- Two checkerboards with fields of 12 and 13 pixels count as copies in some sizes.
- `compare` lists unchanged areas, such as skin, when the whole second picture has other colors.
- In the simulated scans `compare` misses words with a new color, light tints and single letters.

## What the questions are

- **`locate`**: 30 photos and screenshots in 22 changed versions each, such as a crop, a turn or a
  picture on a page. A position counts when each corner is within 1% of the longer side. Then pairs
  that should not match: four other pictures, a plain area, a checkerboard, and the two halves of the
  picture. Two halves of a screenshot can repeat a button or a frame, so some of these answers
  are open to debate. The paintings are real photos by different people.
- **`findCopies`**: 1,000 photos and a changed copy of 200 of them. Then ten versions of a photo among
  40 others, asked with the whole photo and with a crop, and photos that are not there. Then three
  pairs of photos taken one after the other. The second photo is no copy of the first. Both are
  also resized, cropped and put on a page.
- **`compare`**: known changes, such as a letter, a word, a stamp or a new color. In one set the
  picture is only saved again, at another size, quality or brightness. In the other set a second
  scan is simulated: paper color, light, contrast, blur, noise, a small turn and waves in the paper.
  A change is found when the listed places cover a fifth of it. A place is wrong when less than half
  of it lies within 20 pixels of a change.
- **`openView`**: codes, triangles and gaps in lines on 15 large pictures. A program compares the pixels
  of the overview with every possible letter. It also checks that a mark is as clear as a good
  drawing of that size. Smaller codes must be readable in a zoom.

The pictures are made by code with fixed seeds. `expected.json` keeps a hash of all of them. The
check says so when they differ, for example with another version of Sharp.

## What the check does not show

- The second scans are simulated. No page here was scanned on two real scanners.
- There are few real photos of prints: 63 photos of 28 paintings.
- Only three pairs of photos were taken one after the other.
- The reader of the overview is no model. It knows the letters, their size and their place. A lost
  mark shows here, but not how well a model reads a picture.
- Speed and memory are not measured.

## Differences from the plan

[The plan](../../docs/architecture/find-compare-read.md) has numbers from scripts that are not in this
repository. Some questions differ:

| Number in the plan | Here |
| --- | --- |
| 2,000 of 2,024 changed copies placed by `locate` | A fifth of the sources, with those that are set aside. `measure.ts` below asks all of them |
| 1,910 pairs of different paintings | 80 of these pairs, chosen by a fixed seed |
| 196 of 200 copies among 1,000 photos | The same photos and changes, made with Sharp instead of Pillow. The result is the same |
| 927 of 1,000 changes, 13 and 20 wrong places | The same pictures and the same result |
| 500 of 500 changes in screenshots | The same pictures and the same result |
| 296 of 333 changes in simulated scans, 28 wrong places | Rewritten in TypeScript with other random numbers, other pages and letters drawn by the script. These are new pairs, so the numbers cannot be compared |
| Codes and dots that Claude Sonnet 5.6 read | No model runs here |

## Record new numbers

A better number prints the command that records it. Run it with and without `--quick`, look at the
difference in `expected.json` and commit it with the change that made it better. When a number gets
worse on purpose, say why in the commit.

# Measure picture positions

Use Node 26 and the pinned development packages. No files are downloaded. Set `C` to the local
codec corpus root, `S` to the materialized scientific corpus and `D` to an empty work directory.
Use `dev` while changing the matcher. The original `held` split is retired. The review examined
its errors, so it can no longer serve as an independent test. The December results below remain
the original measurements.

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

## Review of corner matches

The original split is used up. The reviewer identified the two false matches in it.
I replayed just those two pairs as regression cases. Both used to return `yes` with
`kind: 'shared'`. Both now return `no`. This does not update the original 2/1080.

### Reproductions

I used only even numbered groups from the local painting collection. I filtered names
with `/^g[0-9]{2}[02468]-\d+\.jpg$/` before opening files. The 39 files represent 18 paintings.
Sort the names and take each pair once, with the earlier name as the part. As in the
review script, use Sharp to apply orientation, fit inside 800 by 800 without enlargement,
and read one gray channel. Call `match` with the two decoded views and their original sizes.
The group label tests identification. It gives no ground truth for corner positions.

I ran the original matcher on all 741 pairs. I also bypassed the 24 by 24 correlation check
and tried the full pixel checks it would skip. None of those checks added a match. The cutoff
of 0.5 stays in place for the full frame shortcut. A failed shortcut still leaves the corner
search available. I checked corner counts and block scores separately on the 24 positives.

A corner now gets one vote per 8 by 8 cell on each side. The votes must span at least
32 pixels in both views. Even the weakest same-painting pair retained 55 votes. At 36 votes
the geometry alone can establish a placement. A smaller count needs a connected patch
where most blocks with detail agree. The search can return `unclear` from eight votes
with some pixel agreement or ten without it. Independent noise produced eight votes
with no matching blocks in a regression test.

| Painting pairs | Original | Revised |
| --- | ---: | ---: |
| Same painting found | 14/24 | 24/24 |
| Different paintings called a match | 0/717 | 0/717 |
| Different paintings marked unclear | 0/717 | 28/717 |

The original answers included eight copies and six shared regions. The revision found
14 copies and ten variants. Of the six pairs across the two Bedroom groups g034 and g036,
five gave `no` and one gave `unclear`. I ran the even pairs once before editing and twice
while developing the revision. I also checked the same-painting pairs, the Bedroom groups
and uncertain results separately. The odd groups remain unopened.

The public function found all 24 same-painting pairs from JPEG paths in two runs.
The views made by the public reader and by Sharp can differ. Both runs gave 14 copies
and ten variants, but g038 changed from variant to copy and g092 from copy to variant
when using the public reader. Check `same` near the cutoff of 0.65.

### Development pairs

I looked at three complete development runs during review, including partial results.
I also checked subsets to diagnose small crops, shared pages, brightness and perspective.
Each column below uses the same 92 sources and the same 1% corner error cutoff as before.
The first column of results comes from the original development run.

| Change | Before | After |
| --- | ---: | ---: |
| Half size | 91 | 91 |
| Quarter size | 89 | 90 |
| Brightness and contrast | 89 | 91 |
| Covered | 92 | 92 |
| Crop 80% | 92 | 92 |
| Crop 50% | 91 | 91 |
| Crop 25% | 84 | 86 |
| Gray crop | 90 | 91 |
| Mirror | 92 | 92 |
| Turn 7 degrees | 92 | 92 |
| Turn 90 degrees | 92 | 92 |
| Screenshot | 84 | 88 |
| Crop, turn and JPEG quality 40 | 92 | 92 |
| Stretch | 92 | 92 |
| Perspective | 63 | 89 |
| Frame | 91 | 92 |
| Blur | 92 | 92 |
| Noise | 92 | 92 |
| Inverse | 92 | 92 |
| 16-bit | 92 | 92 |
| Float | 92 | 92 |
| Shared photo on different pages | 85 | 87 |

All 1961 previously correct placements stayed within 1%. The new total is 2000/2024.
This includes 914/920 ordinary changes. All 88 located screenshots and 87 located page pairs
returned `shared`. Their rectangles covered 85.4% and 80.2% of the labelled image respectively
on average among the matches. There were no positive answers on 276 unrelated pairs
(18 unclear), 92 layouts with a common header (3 unclear), 92 pairs of adjacent strips
(20 unclear), plain pictures or periodic patterns.

The three perspective errors were 1.34%, 1.96% and 1.99% of the longer side.
In each case the search chose an affine map that missed the change in scale across the image.
The other 21 misses include thin images, crops with too little detail and pictures on
pages with few distinct matches. One narrow source was only 51 pixels across in the overview.
The search needs at least 36 pixels on each side of both views.

The search checks the fitted perspective against an affine map using the pixel scores.
For weak placements outside small crops, at least three corner sizes must agree with the
scale to within a factor of 1.5. A small crop can have only a few corners at the right scale.
When the first placement fails for a crop below a quarter of the whole's area, the second
placement can still pass with a connected patch and at least 85% block agreement.

### Unsuccessful searches

I used Node 26 and the same 39 decoded painting views in filename order. Pair view i
with view (i + 13) modulo 39. Make one warmup call per matcher, then measure indices
1 through 39. Alternate which matcher goes first. The original code is at `de9cc617`.
Under shared load the median fell from 550 to 510 ms. The 95th percentile rose from
760 to 821 ms. An earlier pass without the check on corner sizes had medians of 371 ms
for the original and 396 ms for the revised matcher on the same 39 pairs. Compare
within each run because machine load varied.

On the decoded 12 MP pair from `cost.ts other`, four Node calls took 559–815 ms before
and 614–890 ms after. The four Chrome calls took 529–618 ms after. These runs missed
the 500 ms target. The revised matcher allocated 16,358,721 bytes of typed arrays
in the separate allocation pass, plus 24,000,000 input bytes. Peak Node process RSS
including the fixture maker reached 265,692 KiB.

I repeated the Node measurement on the same pair in one process, alternating the order
and collecting garbage before each call. After one warmup per matcher, the median of
ten calls rose from 492.5 to 535 ms. The new checks can spend more time verifying a
plausible position where the original fit collapsed to a few pixels.
