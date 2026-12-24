# Find, compare and read: the plan after 0.29

Status: being built on the local branch `inprogress-30` since 22 December 2026. The maintainer chose
the order, put PDF before PSD, and asked for an ambitious pull request that holds all of it. Names of
functions can still change until then. The [progress list](#progress) says what is finished.

It builds on [image programs](image-programs.md) and lists what it
[changes in earlier plans](#changes-to-earlier-plans).

## Summary

0.29 answers questions about one picture: what is it, make it smaller, count what is in it. The next
questions of agents and developers are about several pictures, and about pictures too large to look
at in one go:

| Question | Today | After this plan |
| --- | --- | --- |
| Which of these files are the same picture? | A hash that finds resized copies | Also crops, turned and mirrored copies, and pictures inside screenshots |
| What changed between these two? | Needs two pictures of equal size | Lines them up first, then lists the changed places |
| What does this large picture show? | One view of at most 1,568 pixels | An overview, sharp views of any part, and positions in pixels of the file |
| What is in this PDF? | `PDF: The header is recognized` | Its figures and scanned pages as pictures, straightened and cleaned |
| What is in this PSD? | `PSD: The header is recognized` | The picture, and each layer with its name and place |

The first three rest on one piece that we do not have: finding where one picture sits in another.
The prototype of that piece works, so it comes first.

**The pieces have to work together.** A new reader is worth most when every operation takes it at once: a crop
found on page 74 of a PDF, a PSD layer compared with an exported PNG, a zoom into the place that a search
returned. So a reader counts as finished when it passes [the test of all pairs](#9-everything-works-with-everything),
and an operation when it takes every reader. A new name on the root import needs a reason that no option of
an existing function can meet.

## What was measured

### Finding one picture in another

A prototype of about 200 lines of TypeScript describes corners of a picture at eight sizes, matches
them, and looks for one shift, turn and size on which most of them agree. Then it compares the
pixels under that position. I ran it on 62 photos and 24 screenshots. Each was changed in 12 ways and
saved again as a JPEG, except the last way.

| Change | Hash of 0.29 | Prototype |
| --- | ---: | ---: |
| Half size | 85 of 86 | 85 of 86 |
| Quarter size, JPEG quality 50 | 85 | 86 |
| Brighter with more contrast | 85 | 85 |
| 18% of the picture covered | 31 | 85 |
| Cropped to 80% of each side | 1 | 86 |
| Cropped to 50% of each side | 0 | 85 |
| Cropped to 25% of each side | 0 | 82 |
| Turned by 90 degrees | 0 | 85 |
| Turned by 7 degrees | 1 | 86 |
| Mirrored | 0 | 86 |
| Gray, cropped to 70% and half size | 0 | 86 |
| Placed in a screenshot of another page | 0 | 81 |
| **All 1,032 copies** | **288** | **1,018** |
| 602 pairs of unrelated pictures, wrongly found | 0 | 0 |

The hash counts as found at 10 or fewer different bits of 64. The prototype was in the right place,
within 1% of the longer side, for 1,012 copies. The median error was between 0.004% and 0.17%.

What this does not show:

- I chose the limits of the prototype after seeing these pictures. The numbers for the real thing
  must come from pictures that nobody tuned on.
- Two of the "unrelated" pairs share real content. Two Wikipedia pages have the same header, and two
  news sites show the same photo. A yes or no is therefore not enough. The answer has to say which
  part agrees.
- A plain sky or an empty page has nothing to match. "Cannot tell" must be its own answer.

### Finding one picture among many

Describing a picture takes about 0.1 s and matching a pair 0.08 s, or 1 s with the finer look for
small crops. All pairs of 1,000 pictures would take 11 hours. An index has to name a few candidates.
I built one over 336 pictures and asked for the source of each copy:

| Copy | Source is first | Source is in the first 20 |
| --- | ---: | ---: |
| Cropped to 80% | 85 of 86 | 85 |
| Cropped to 50% | 76 | 83 |
| Gray, cropped to 70% and half size | 81 | 85 |
| Cropped to 25% | 30 | 53 |
| Placed in a screenshot | 20 | 63 |

A lookup took 0.5 s, and the index 0.5 MB per picture. The seven easier changes were in the first 20
for 599 of 602 with a simpler form of the index. Small crops and screenshots are open work, and so
is the memory for 10,000 pictures.

These are the numbers of the prototype. The index that is merged now holds 19 kB per picture in a file and
67 to 72 kB in memory. On pictures that were set aside, the source was in the first 20 for this many copies:

| Pictures in the index | Cropped to 50% | Cropped to 25% | Placed in a screenshot |
| ---: | ---: | ---: | ---: |
| 1,000 | 54 of 54 | 51 of 54 | 52 of 54 |
| 5,000 | 54 of 54 | 51 of 54 | 50 of 54 |

Only 160 of these pictures are originals. The rest are generated mosaics, so this says little about 5,000
unrelated photos.

### Looking at a large picture

We put four small labels with codes and 9 to 17 magenta dots on six pictures: a photo, a wall of photos, a
page, a screenshot of 1,313 x 8,008 pixels, and two pictures of 12,000 x 9,000 pixels. Claude Sonnet 5.6 read
the codes, counted the dots and gave the center of one label. The first four pictures had two attempts for
each way, the two largest three. The overview was at most 1,568 pixels long.

| What the agent got | Codes, first four | Codes, two largest | Dots right | Mean cost, first four | Mean cost, two largest |
| --- | ---: | ---: | ---: | ---: | ---: |
| One shrunken copy | 24 of 32 | 0 of 24 | 6 of 14 | $0.016 | $0.016 |
| Overview and all parts at full size | 32 of 32 | not tried | 8 of 8 | $0.112 | not tried |
| Overview and a zoom command | 32 of 32 | 24 of 24 | 14 of 14 | $0.068 | $0.084 |
| The file and common packages | 32 of 32 | 24 of 24 | 13 of 14 | $0.059 | $0.116 |

- **Letter size in the copy decides.** Letters with a font size of 6 pixels or more in the copy were read each
  time (24 of 24 codes). At 3 pixels no code was read (0 of 32), and one attempt made up four codes.
  Sizes between 3 and 6 pixels were not tested.
- **Six pixels is a rule of thumb.** It comes from one model, one font, strong contrast and Latin letters.
- Positions were within 3 pixels in every way, also in the copy of the largest pictures.
- Sending all parts costs more than zooming and was not more accurate.
- Zoom was cheaper than common packages on the two largest pictures, and not on the first four. With 6 and 8
  attempts in each group these are small differences.
- **The test favors common packages.** The labels and dots have colors that a script can search for, and that
  is what agents without zoom did. A crack in a wall or a wrong part on a drawing has no such color.

**The finished `purejsimage view`, 22 December 2026.** Six large pictures with one odd thing each, and questions
that do not say where to look. Claude Sonnet 5.6 had two attempts for each picture:

| What the agent got | Right | Mean cost | Mean time |
| --- | ---: | ---: | ---: |
| One shrunken copy | 9 of 12 | $0.022 | 6.5 s |
| All parts at full size, one attempt each | 6 of 6 | $0.042 | not compared |
| `purejsimage view`, with its guide | 12 of 12 | $0.048 | 17 s |
| A ready overview and a small zoom script | 12 of 12 | $0.036 | 10 s |
| The file and common packages | 12 of 12 | $0.070 | 23 s |

- Positions were within 5 pixels in every way.
- `view` cost about a third less than common packages and was as accurate. It was not more accurate.
- The small script was cheaper still. The agent had its overview without a call, and one command to know.
- The pictures were rather easy. The odd thing was mostly visible in the overview, also at 1,568 pixels. This test
  can therefore not show whether zooming helps to find something that the overview hides.

### What real PDFs hold

I looked at 62 PDF files that were at hand, by structure and without reading their content. A
prototype of about 130 lines finds the objects, reads the page tree and follows the content of each
page as far as it places pictures. `pdfimages` from Poppler was the reference.

| | Files |
| --- | ---: |
| Opened by both, and both name the same pictures on the same pages | 40 of 41 |
| Protected against changes, but open without a password. The prototype refuses them | 16 |
| Cannot be opened by one of the two: damaged tables, or LZW streams that the prototype lacks | 5 |

Among the 35 files with pictures that the prototype could read:

- 26 hold JPEG, 17 Deflate, 4 JPEG 2000 and 4 CCITT fax. We decode all of these. None holds JBIG2,
  which we do not decode. Scanned books are another matter, see milestone 5.
- Only 7 have a page that is one large picture. In the others, pictures are figures between text. The
  list of figures with their page and place is therefore as useful as the scanned page.

## Milestones

The order is the order of work. Everything lands on `inprogress-30` and goes out in one pull request.
The version number and the release are decided separately.

| | Milestone | A user can then |
| ---: | --- | --- |
| 1 | [Right answers and findable functions](#1-right-answers-and-findable-functions) | Trust the readers, and find `convert()` in the docs |
| 2 | [Where is this picture?](#2-where-is-this-picture) | Get the place of one picture in another |
| 3 | [Look closely](#3-look-closely) | Give a model an overview and sharp parts, and get positions back |
| 4 | [Copies and changes](#4-copies-and-changes) | Find copies in a folder, and see what changed |
| 5 | [Pictures of a PDF](#5-pictures-of-a-pdf) | Get figures and scanned pages without a PDF program |
| 6 | [PSD, HTJ2K, OpenEXR and DNG](#6-psd-htj2k-openexr-and-dng) | Open four more kinds of files |
| 7 | [Three website tools](#7-three-website-tools) | Do 3, 4 and 5 in a browser tab with their own files |
| 8 | [Proof](#8-proof) | Read honest numbers for all of it |
| 9 | [Everything works with everything](#9-everything-works-with-everything) | Use any operation on any picture in any file |
| 10 | [Polish before the release](#10-polish-before-the-release) | Rely on it from the first day |
| 11 | [Grow without weight](#11-grow-without-weight) | Ship a small app, however large the library gets |
| 12 | [Checks that follow the change](#12-checks-that-follow-the-change) | Wait minutes for a pull request, not for every format |

2 has to come before 4. 3, 5 and 6 run next to the others. 9 comes before 7, and 7 follows the parts that it shows. 10, 11 and 12 run next to 8 and add no new format.

### 1. Right answers and findable functions

- [x] MAR345: values above 65,535 were stored one pixel too early.
- [x] The online reference, the convert guide and `llms-full.txt` show `convert`, `convertMany`,
  `inspect`, `openImage`, `run`, `runMany` and the inspection functions, with checked examples.
- [x] The page with the agent benchmark, with all 40 tasks and every miss.
- [x] `inspect()` names files that are no picture at all: a Git LFS pointer ("run `git lfs pull`"),
  an HTML page or a JSON error saved under a picture name, and an empty file.
- [x] `crop({ left, top, width, height })` failed with "Crop x is invalid". The message says which
  names to use, because agents bring the names of sharp.

Done when: each has a test, and `npm run check` passes.

### 2. Where is this picture?

```js
import { locate } from 'purejsimage'

const found = await locate('cutout.png', { in: 'poster.tif' })
if (found.answer === 'yes') {
  found.corners      // the four corners of the cutout, in pixels of the poster
  found.turn         // 90
  found.scale        // 0.42
  found.mirrored     // false
  found.same         // 0.97: share of the cutout that looks the same there
  found.toWhole(10, 20)
}
```

`answer` is `yes`, `no` or `unclear`, and `reason` says why it is unclear: too little detail, or
several places that fit equally well, as on tiles or wallpaper.

First comes the set of pictures that says whether it works. It is made by a script from openly
licensed files, so nothing large is committed. Each pair has its true position:

- copies: 12 or more kinds of change, one by one and combined
- pairs that look alike and are not copies: burst photos, pages with the same header, two pictures
  of the same place, repeated patterns, pictures with little detail
- scientific pairs: neighboring slices, two channels, two exposures

One third of the sources is set aside and only used for the published numbers.

Done when, on the pictures set aside:

- at least 98% of single changes are found and placed within 1%, except 25% crops and screenshots,
  which need 90%
- at most 1 of 1,000 pairs that share nothing gets `yes`
- pairs with shared parts report those parts, with the share of the picture they cover
- a pair takes at most 0.5 s and 64 MiB of buffers for two photos of 12 megapixels, without the
  decoding, in Node.js and in a browser

**State on 22 December 2026:** `locate` is merged. It answers `yes`, `no` or `unclear`, and `yes` says whether the
picture is a copy, a variant or a shared region.

| Test | Result |
| --- | --- |
| 2,024 made pairs in 22 kinds of change | 2,000 placed within 1% |
| Different photos of the same painting, 43 pairs | 43 found. 19 of them were kept apart until the end |
| Different paintings, 1,910 pairs | none matched, 80 unclear |
| Look-alikes, 13 pairs, such as two versions of one painting | none called a copy. Two prints of one woodblock are a variant |
| Unrelated pictures of that set, 312 pairs | none matched, 4 unclear |

- One comparison takes about 0.5 to 0.6 seconds, so the aim of 500 ms is missed by a little.
- The Mona Lisa and the copy in the Prado count as pictures with a shared region, 13% of the area. They share
  their outlines, so this is not simply wrong, but a reader should know that `shared` can mean this.
- A crop of a scanned PDF page is found in the PDF within half a pixel.

### 3. Look closely

```js
import { openView } from 'purejsimage'

const view = await openView('site-plan.tif', { for: 'claude' })
view.overview                       // { bytes, width, height, tokens }
view.hidden                         // 'Letters smaller than about 23 pixels of the file are not readable here …'
const part = await view.zoom({ x: 2100, y: 900, width: 800, height: 600 })
part.toFile(412, 230)               // { x: 2512, y: 1130, stored }: pixels of the file
```

- The same from a shell, because agents work there: `npx purejsimage view plan.tif` writes the
  overview, and `--zoom 2100,900,800,600` a part. Both print how to get back to pixels of the file.
- Works on everything `inspect()` opens. Measured values get a display range, and `zoom` keeps the
  range of the overview unless told otherwise, so that brightness can be compared.
- `for` picks the size limits and the token estimate of a model family. They are one table with a
  date and a link to the vendor's page. `maxEdge` and `maxTokens` work for every other model. The
  estimate says that it is an estimate.
- `view.hidden` says how large letters must be in the file to be readable in the overview, from the
  measured limit of 6 pixels. This matters most, because nothing else tells the agent what it cannot see.
- `view.tiles()` returns all parts at full size, for callers that cannot ask twice. It says the number of
  parts and tokens first, and has a limit. Zoom is the default in the guide, because it costs less.
- It never calls a model and needs no key.
- The limit for readable letters is an estimate, and the text says so. We measure it for letters between 2 and
  10 pixels, three fonts, strong and weak contrast, two JPEG qualities, one script that is not Latin, and two
  models. The published value is the size that nearly all attempts read, with the range next to it.
- **Does zooming help when nobody says where to look?** Half of the test questions name no place: "What is wrong
  on this drawing?" We count right answers, parts looked at, and cost, against one view and against all parts.


Done when: on pictures and questions that were not used here, and that no color search can answer, agents
with `openView` answer at least as many questions right as with every other way we test, positions are within 1% of the longer side,
and a GeoTIFF or slide of 1 gigapixel gives its overview from stored levels in under 256 MiB.

**State on 22 December 2026.** `openView` and `purejsimage view` are merged and tested in three browsers' engines
before the last merges.

- Accuracy: 12 of 12, equal to the best other way. Positions are within 1%.
- A TIFF of 1.08 gigapixels gives its overview in 3.3 seconds. The process needs 206 MiB at most.
- It opens every [picture address](../picture-addresses.md): a page or figure of a PDF, a PSD layer, an OpenEXR
  channel, a camera raw file.
- The size of readable letters is measured now. Two models read 1,152 groups each: random words and codes in three
  fonts, black and light gray, and Chinese characters, as `openView` writes them and as JPEG with quality 60.

  | Font size in the picture | Words, Sonnet 5.6 and Haiku 5.5 | Codes | Codes misread without a warning |
  | ---: | ---: | ---: | ---: |
  | 3 | 27%, 4% | 0%, 0% | 0%, 0% |
  | 4 | 90%, 35% | 23%, 0% | 17%, 0% |
  | 5 | 96%, 79% | 58%, 15% | 29%, 25% |
  | 6 | 100%, 96% | 90%, 65% | 10%, 27% |
  | 7 | 100%, 98% | 100%, 88% | 0%, 13% |
  | 8 | 100%, 100% | 100%, 94% | 0%, 6% |
  | 10 | 100%, 100% | 100%, 100% | 0%, 0% |

- 6 pixels hold for words. Codes and numbers need 10, and between 5 and 8 pixels the models gave wrong codes
  although they were told to write "?". `hidden` now names both sizes. Chinese needs 8 and 10 pixels.

### 4. Copies and changes

```js
import { findCopies } from 'purejsimage'

const result = await findCopies('photos', { index: 'photos.index' })
result.groups[0]
// { names: ['a-small.webp', 'a.jpg', 'poster.png'],
//   links: [{ from: 'a-small.webp', to: 'a.jpg', kind: 'resized', scale: 0.25, same: 1 },
//           { from: 'a.jpg', to: 'poster.png', kind: 'inside', corners: [...], same: 0.98 }] }
```

- Four steps from cheap to costly: equal bytes, equal pixels, the hash, then `locate` for the
  candidates of an index. `foundBy` names the step and `kind` the change.
- It reports and never deletes, moves or picks "the best". It gives the facts for that choice:
  size, format, bytes and quality.
- `index` keeps the work, so a second run reads only new and changed files. A browser passes `File`
  objects.
- Memory is limited and stated for each 1,000 pictures.
- **One picture against a collection:** `findCopies('fcc-documents', { of: 'pcb-photo.jpg', index })` lists where this
  picture occurs. A second question to the same index reads no file again.
- **Pictures inside files count too.** Figures and scanned pages of a PDF and layers of a PSD get their own
  entries. A result names them by file, page and dataset, in the form that
  [every other function takes](#9-everything-works-with-everything).
- **The file of the index is made for large collections.** It is written in parts that never change after they
  are written. New files add a part, and parts are joined now and then. A lookup reads only the lists that it
  needs from disk, so memory follows a fixed limit and not the number of pictures. In a browser the file
  lives in the private storage of the page.

| Pictures | Index file at 19 kB each | In memory if all of it were loaded |
| ---: | ---: | ---: |
| 10,000 | 190 MB | 0.7 GB |
| 100,000 | 1.9 GB | 7 GB |
| 1,000,000 | 19 GB | 70 GB |

  The last column is why the lookup has to work from the file. This plan proves it at 100,000 entries, made from
  real descriptions. A million is a goal of the file format, not a condition for this pull request.

Changes between two pictures need no new function. `compare` learns to line them up:

```js
const changes = openImage('after.png').compare({ with: 'before.png', align: 'auto' })
const [table, picture] = await Promise.all([changes.table(), changes.look()])
```

- `align: 'auto'` uses `locate`, so size, crop, shift, turn and mirroring do not matter. The result
  says what it did. Without `align` two different sizes stay an error, as today.
- New columns: color difference that matches what people see (CIEDE2000), and each changed place in
  pixels of both pictures.
- `ignore` takes regions, such as a clock in a screenshot. `tolerance` absorbs JPEG noise.

Done when: 1,000 photos with 200 known copies finish in 10 minutes and 1 GiB on 4 cores, with at
least 95% of the copies and no wrong group. A lookup among 100,000 entries takes under 2 seconds and 256 MiB, and
adding 100 files to them does not rewrite the index. For 100 pairs of screenshots with known changes, every
change of at least 8 x 8 pixels is listed, and equal pictures saved again as JPEG give none.

**State on 22 December 2026.** `findCopies` and `compare` with `align: 'auto'` are merged. The conditions
hold except the time of a lookup that finds nothing. The defects below, which no condition named, are fixed.

| Condition | Result |
| --- | --- |
| 200 copies among 1,000 photos, on 4 cores | 196 found, no wrong group, 4.4 minutes, 644 MiB. On 23 December 2026: 1.6 to 2.3 minutes, 498 MiB for a folder |
| Lookup among 100,000 entries | 0.71 to 1.40 s, 149 MiB |
| The same for a picture that is not there | 2.5 to 4.6 s, 217 MiB, on a busy machine. It checks up to 20 candidates instead of 3, because 3 missed a figure in a folder of papers. This is over the aim of 2 seconds |
| Adding 100 files to them | 17 s, and the old data stays byte for byte. Needs 412 MiB |
| Index file | 16.2 kB for each entry |
| Photos of paintings, not used while building | all 43 pairs linked, no mixed group |
| Changes in pairs of screenshots | all 500 changes in 100 pairs, and none in 100 unchanged JPEG copies |

- **A question gave too few places.** With ten versions of one photo in a folder, the whole photo found six and a
  crop found one, without a word about the others. Both find all ten now, also inside PDFs, and a note counts the
  candidates that were not checked.
- **Two photos taken one after the other counted as copies.** Two of three such pairs from raw files ended in one group.
  They are now links of the kind `separate-shot`. The capture time or small movements tell them apart, so a
  burst of a still scene without capture times can still pass as copies.
- **`compare` could not judge pictures of different size.** An unchanged map against its own copy at a fifth of the size
  gave "96.2% of the pixels differ" and a similarity of 0.473. It now leaves out detail that the smaller picture
  cannot hold. A photo and its copy at 18% have a similarity of 0.991, up from 0.591.
- **`compare` hides a real change after compression.** One changed patch in photos and screenshots that were saved
  again was the first listed place in none of 20 pairs. `compare` now estimates the noise from the pair itself, and the
  patch is the only listed place in all 20. On 100 pairs of clean screenshots all 500 known changes were found, and 100
  pictures saved again as JPEG gave none, so this condition holds. A harder set that was set aside before tuning, with resizing down to 37%, WebP and
  brighter copies, gave 927 of 1,000 changes, 13 wrong places next to them and 20 on 200 unchanged copies. A shift of one color by 20 of 255
  is missed in 70 of 200 cases, and the report says that small edits can be lost.
- **`compare` said "100% of the pixels differ" for two scans of one page.** It now takes paper, light, contrast,
  sharpness and a small shift out of the places, and says so. On 122 pairs with other sources than those used to
  tune it, it lists 296 of 333 known changes and 28 wrong places. The second scan of these pairs is simulated. Real
  pages from two scanners were not tested. An earlier version was measured once on the same pairs. Before it listed 4, with 145 wrong places. Of 48
  unchanged pairs, 46 have no place at all. It misses about half of the words that only changed color. The table
  has up to 20 places instead of five, because a page often has more than five changes.

### 5. Pictures of a PDF

The maintainer asked for this before PSD: more people have PDFs.

```js
await inspect('report.pdf')         // 12 pages, 9 figures: page, place, size and encoding of each
await convert('report.pdf', { dataset: 4, format: 'png' })              // one figure
await convert('scan.pdf', { page: 3, format: 'png' })                   // one scanned page
openImage('scan.pdf', { page: 3 }).straighten().evenLight().threshold({ below: 'local' })
```

1. **The container.** Page tree, cross-reference tables and streams, object streams, page rotation,
   and pictures with their position on the page. CCITT, JPEG, JPEG 2000, Deflate and LZW go to the
   decoders that we have. Damaged tables are rebuilt by a bounded scan. Files that open without a
   password are read, as every viewer does, and their permission flags are reported.
2. **Layered scans.** Background, mask and foreground are put together at the size of the sharpest
   layer. That is one picture per page, as people see it.
3. **Page clean-up as steps**, for photos of paper too: `straighten` (small angles), `evenLight`,
   removal of specks and black borders, `rectify` for a page photographed at an angle, empty pages
   and double pages.
4. **JBIG2**, a decoder of its own that the PDF reader uses. None of the 62 files needs it, but scanned
   books do: two public botany books of 208 pages hold their text as JBIG2 masks over JPEG 2000.

It is no PDF renderer. A page with text or drawings is reported with what would be missing, and
`convert` refuses the page. Its figures can still be converted one by one. Files that need a password
are refused. Text recognition stays with other tools, and one example shows how to hand a page to one.

It is a separate import, `purejsimage/readers/pdf`, that the short functions load when they see a
PDF, so nothing else grows.

Done when: figures equal the output of `pdfimages` pixel for pixel, scanned pages equal the picture of
`pdftoppm` at the same size within a stated tolerance, 512 damaged files end in an error and not in a crash or a hang, and a
page needs at most 128 MiB. Straightening is within 0.2 degrees on pages turned by known angles.

**State on 22 December 2026.** Points 1 and 2 are merged. Measured against Poppler:

| | 13 public files | 62 files at hand, not used while building |
| --- | ---: | ---: |
| Opened | 13 | 60. Poppler opens 59 of them and cannot open the other two |
| Figures found | 831 of 831 | all but 2, in one file |
| Scanned pages within the tolerance | 327 of 327 | 5 of 7. One is too large, one holds damaged JPEG 2000 |

- Figures are not always equal pixel for pixel. JPEG and JPEG 2000 pictures differ by rounding, mostly by
  1 of 255. The first condition therefore holds for lossless pictures only.
- At first 14 of the 62 files did not open, and none of the public files showed why. Ten count a line
  end with the compressed data, and in two a single page stopped the whole file. Both are fixed.
- A large scan as PNG in memory takes 135 MiB above the file, and 83 MiB with a sink. The limit holds
  only with a sink.
- 14 more public files showed five defects, all fixed: a PDF behind other bytes, key fields that Acrobat
  fills to 127 bytes, page programs split inside a list, one wrong place in the table, and a wrong stream
  length. All 14 open now, and the pages compared with Poppler are within the tolerance.
- Colors of printing inks with complex tint functions are refused with a message: 4 of the 62 files.
- JBIG2 scans are read since the same day: 242 of 242 pages are within the tolerance, and 115 of the 117 JBIG2 test
  files of SerenityOS that can be compared give their known picture. The other two hold more than 65,536 symbols.
- Points 3 and 4 are merged as [steps of a program](../pages.md). On 23 scanned pages that were not used while
  building, the angle is within 0.13 degrees on all 17 pages with text at four known angles, and 0.25 on one of
  them, a title page. The six pages without text stay as they are. Tesseract reads about as many words
  after the steps as before on 8 clean pages.

### 6. PSD, HTJ2K, OpenEXR and DNG

Four readers that do not depend on each other. Each is a separate import, checked against software
that is not ours, with limits and a fuzz test.

| Format | First step | Then | Files to test with |
| --- | --- | --- | --- |
| PSD and PSB | The merged picture: 8, 16 and 32 bits, gray, RGB, CMYK and indexed, raw and PackBits | The list of layers with name, place, opacity and blend mode, and each layer as its own picture | ImageMagick writes simple files. Real files with layers are still needed |
| HTJ2K | Lossless DICOM slices, because one of the 40 agent tasks needs it and none of ten attempts solved it | Lossy, and JPH files | One DICOM series is here. A second encoder is still needed |
| OpenEXR | Half, float and integer channels in scan lines and tiles, with ZIP, RLE and PIZ, as values | Several parts, smaller levels | The Academy Software Foundation publishes sample files |
| DNG | The full-size preview that cameras store | Linear and lossless JPEG raw data, with black level, white balance and demosaicing | raw.pixls.us offers files under CC0 |

A PSD without its merged picture gets a message that says so. Layer effects, text and adjustment
layers are named in the list and not drawn. The merged picture that Photoshop stored is what people
see, so it is the default.

A format is published as supported when at least five real files from different programs open, under a
license that allows tests. Until then its page says "experimental".

**State of HTJ2K on 22 December 2026:** merged as experimental. 160 random streams from OpenJPH open, and all
agree with OpenJPH or OpenJPEG: 141 exactly, 16 lossy ones within 1, and three lossy ones within 3 where
OpenJPH turns the brightest pixels black. The CT slice that stopped ten of ten agents gives the right values.
Block decoding is 7.3 times as fast as our classic decoder on a 12 megapixel picture.

**State of OpenEXR on 22 December 2026:** merged as experimental. 150 random files written by OpenEXR agree bit for
bit in eight compression modes and all three sample types, and so do 14 published sample files. Deep data, DWAA
and DWAB are refused. A picture is clipped at white, and the report says so. Files with separate brightness
and color channels give a gray picture so far. We still need files from several programs.

**State of PSD and PSB on 22 December 2026:** merged as experimental, with both steps of the table. Of 150 random files
from ImageMagick 149 give the right samples. The other is one half-transparent pixel, where the file does not
say whether white was mixed in. 24 of the 29 real files give their merged picture, and the other 5 have none.
Blending, layer effects and writing are left out. Spot colors have no real test file yet.

**State of DNG on 22 December 2026:** merged as experimental. The stored values of all 28 files at hand equal those
of tifffile and imagecodecs in all 32 sample planes. A photo comes from the preview that the camera stored, or is
developed from the raw values. Developed photos are on average 10 to 12 of 255 darker than the pictures of the
camera, because cameras add their own contrast. No color cast was seen by eye.

DDS, KTX2, XCF, ORA, SVG and other camera raw formats wait for someone who needs them.

### 7. Three website tools

One page each, on the user's own files, without an upload:

- **Find copies**: drop a folder, see the groups with the reason for each.
- **What changed**: drop two pictures, see them lined up, with a list of changed places.
- **What a model sees**: drop a picture, see the overview at the size of a model, what gets lost, the
  tokens, and zoom.

Each shows the program or the few lines of code that do the same. The PDF pages open in the inspector.

Done when: each works in Chrome, Firefox and Safari's engine with files from the test set, on a
screen of 390 pixels too, and has a Quick Answer, a title and a description.

**State on 22 December 2026.** All three pages are merged: [/copies/](https://purejsimage.com/copies/),
[/compare/](https://purejsimage.com/compare/) and [/view/](https://purejsimage.com/view/), once the website is published.
Their tests pass in the three engines. "What changed" uses the automatic noise limit unless the reader chooses
"Every difference" or a limit. A photo of Old Faithful at half size and JPEG quality 65 shows no local change, although
98.56% of its pixels differ, and a patch of 20 x 15 pixels pasted into it is the only place that gets marked.
1,000 small pictures in "Find copies" took 45 seconds and 423 MiB in Chrome. Full-size photos were not measured.

### 8. Proof

- The agent test runs again on the finished package with the same 40 tasks, and with new tasks for
  copies, changes, large pictures and PDFs. Common tools get the same questions.
- **The agent test becomes a series.** The same tasks run for each release, and the page shows four groups over time:

  | Group | What the agent may use |
  | --- | --- |
  | Common tools | What the last test allowed |
  | Earlier releases of PureJsImage | 0.28.0 and 0.29.0 are measured |
  | This release | The packed file |
  | Free choice | Any package it can find and install. PureJsImage is not mentioned |

  Each group reports the cost of a right answer, wrong answers without a warning, tasks solved, and time. The last group also reports how
  often the agent chose this library, and what it chose in its place. It runs in a container, because the
  agent installs packages from the internet. A run of 120 attempts cost about $30 in December 2026.
- The deterministic checks of milestones 2 to 5 become scripts with pinned inputs. The long ones run
  by hand or once a week, and never in the normal checks of a pull request.
- Milestone M7 of image programs, the promise that a saved program keeps working, is finished here. `scripts/saved-programs.ts`
  freezes the steps of a version with their values and defaults, and what 114 programs give. `tests/saved-programs.test.ts` runs them
  on every later version. All programs of 0.29.0 give the same numbers on 22 December 2026.

Done when: the published page has the numbers of this package, with every miss.

**State on 23 December 2026.** Done. The [results](image-programs-evidence.md#all-40-tasks-again-with-a-repaired-test-box) are on the page,
with every task and every miss.

- The 40 tasks of 0.29.0 ran again because the old test box damaged some commands. There this version is right far
  more often than common tools.
- The 20 new tasks hardly separate the groups. Every group is near the top, and every failure ran out of time. Only one task was
  solved with this library alone: find five cutouts in 38 PDF reports. The next set needs more tasks with many files.
- Agents that could install anything never chose this library. Installing it was not enough either: most agents did not open it without a hint.
- Two things differ from the plan. The free choice group ran only the new tasks. Times are not compared,
  because the groups ran at different hours on a busy computer.

### 9. Everything works with everything

I took ten kinds of pictures and used each in six ways on the merged branch: `convert`, `preview`, `locate` with a crop of
it, `compare` from both sides with a PNG made from it, and saving a part.

| Works in every way but one | Has gaps |
| --- | --- |
| JPEG, PDF page, PDF figure, PSD picture, HTJ2K, GeoTIFF, DICOM slice | OpenEXR picture, OpenEXR channel, PSD layer |

- `compare({ with: bytes })` fails for all ten with "Expected a plain object". It takes a path or an open image only.
- `convert` shows an OpenEXR file as a color picture. `preview`, `locate`, `compare` and `openImage` ask for a channel.
- `convert` refuses the name of a channel that all other functions take.
- A layer or a picture in one plain color cannot be lined up with its own copy, because it has no details. Equal
  shape and equal pixels should be enough.

What we build:

- **One address for a picture.** `{ file, page }`, `{ file, dataset }` or `{ file, at }` means the same picture in
  `convert`, `preview`, `openImage`, `openView`, `locate`, `compare` and `findCopies`. Results contain it as plain JSON,
  so the result of one call is the input of the next:

```js
const { places } = await findCopies('fcc-documents', { of: 'pcb-photo.jpg', index: 'fcc.index' })
const [first] = places              // { picture: { file: 'filing.pdf', page: 74 }, box: { x, y, width, height }, ... }
const view = await openView(first.picture)
const detail = await view.zoom(first.box)
```

- **The table above as a test** with one small file for each kind. A new reader or a new operation adds a row or a
  column, and an empty place needs a written reason.
- The report of `inspect` names the next useful call for that file, so that an agent finds the operations.

Done when: every place in the table works or has its reason, the example above runs on a real PDF in Node and in a
browser, and an agent that only has the README solves it.

**State on 22 December 2026.** Picture addresses are merged. The table holds twelve kinds of pictures and seven
operations, and all places work. Two gaps were closed on the way: an OpenEXR or DNG file opens as a color picture
unless a channel or the sensor is chosen, and a flat layer matches its own copy. `findCopies` gives such
addresses too and is in the table. The example above found the right figure among three real papers, and its zoom gave
the same pixels in Node and Firefox.

An outside review found that a found picture could not go straight into `openView`: Node looked for its name in the
working directory, where another file of that name can lie, and a browser got a text. Now every address in a report, in
`places`, `files` and `groups`, holds a full path in Node and the file itself in a browser. 162 checks pass with nested
folders, one file name everywhere, a decoy in the working directory and saved indexes. `run` and `runMany` take addresses too.

Agents tried the example with the packed library, offline: a small JPEG copy of a part of a figure, seven open papers, and
the question which file and page it comes from, plus the same part in full quality. Claude Sonnet 5.6, three tasks.

| Group | Right | Time | Cost |
| --- | ---: | ---: | ---: |
| Our package among the common ones | 7 of 7 | 42 to 241 s | $0.12 to $0.27 |
| Common packages only | 3 of 3 | 85 to 283 s | $0.14 to $0.21 |

- Four of the seven used the search. The other three never opened the library and wrote their own PDF decoder, which was
  enough for these files. So the pieces work together, but this test does not show an advantage in cost or correct answers.
- The first run of the third task read `package.json`, saw no word about PDFs and went its own way. The description names
  them now. It helps only agents that look, and two of the later runs did not.
- Milestone 8 needs tasks where a decoder written on the spot is not enough: many files, scans, layers and turned copies.

### 10. Polish before the release

Approved on 22 December 2026. The branch adds about 37,800 lines, and each outside review found its worst defects
where two new parts meet. So this milestone checks and hardens what is there.

1. **What slows agents down.** Read every run of milestone 8, fix the most common causes of trouble in messages, guides and
   defaults, and repeat with fresh tasks. Done when a round brings no new cause that two runs share.
2. **Reviews by area.** Finding and comparing, PDF, the four new formats, views and addresses, the website, and
   one reviewer who only has the packed file. Done when every confirmed defect is fixed or written down here.
3. **Damaged files.** The release fuzz run covers the registered codecs only. PDF, JBIG2, PSD, OpenEXR, DNG and HTJ2K join it,
   and a long run with more kinds of damage is part of the nightly scripts. Done when 1,000,000 damaged files end in a
   result or an `ImageError`, within the limits for time and memory.
4. **Names and defaults.** They are easy to change now and hard to change after the release. One look at every new name, option
   and default, together with the promise for saved programs in milestone 8.
5. **Speed and memory.** A lookup that finds nothing takes 2 seconds or less among 100,000 entries. Grouping 1,000
   photos needs less than 512 MiB. The memory goal is met on 23 December 2026: a folder of 1,000 photos needs 498 MiB.
6. **The front door.** The homepage shows the three new tools and one example that uses several functions together,
   and links the results of milestone 8.

Reading frames of a video stays out. Rendering whole PDF pages has its own plan, `docs/architecture/pdf-pages.md`. The maintainer
approved its start on 23 December 2026 and decided the same day that it ships in this release, because each release takes long.
It stays an import of its own, so an app that draws no pages carries none of it.

**State on 23 December 2026.**

- *Reviews.* Every confirmed defect of the reviews by area and of two more outside reviews is fixed or written down here.
  Two reviews of the newest code found 17 more, all fixed. The worst: two equal crops inside one part of a large picture gave
  a sure `yes` for one place, and narrow digits in a PDF lost zeros.
- *An empty answer.* An agent got the right "nowhere" from `findCopies` after 7 minutes and then drew all 1,064 pages itself,
  because the note said twice that text and drawings are not searched. The note now says what the answer means for a photo.
- *What slows agents down.* In one run of all 20 new tasks with one line in the project notes, 19 were right, and one ran out
  of time after 30 minutes. The six slowest tasks were read step by step, and their causes were fixed. Repeated once each, all six were right:

  | Task | Before | After |
  | --- | ---: | ---: |
  | What changed between two scans | 293 s | 276 s |
  | Find the old drawing and compare it with the new one | 847 s | 210 s |
  | From which layer is each seed | 1,525 s | 122 s |
  | Which poster used this photo | 153 s | 76 s |
  | What changed on a map | 105 s | 60 s |
  | Where are these cutouts from | out of time | 1,050 s |

  Agents spent most of the time on checking answers by eye, one picture at a time. `locate`, `compare` and `findCopies` now make a sheet
  that shows each answer next to the question, and all six runs used it. One run for each task shows the direction, not
  an exact gain.
- *The last round.* The full test of milestone 8 showed two more causes that several runs shared. Agents searched again for
  each file without a group, although the groups were already right. And all six agents that grouped a folder tried `sheet: true`,
  which only worked together with `of`. The guide now says the first, and the second call draws the groups. Four attempts with
  the corrected guide were right, three of them in 69 to 96 seconds, and none searched file by file. Four more with the new sheet were right too, in 12 to 18
  steps, before 18 to 26. One of these still searched file by file, for 157 seconds.
- *First search in PDFs.* 38 reports with 1,064 pages and about 2,200 pictures need 117 seconds of processor time for the first
  question, before 193 (each measured once), and 1 to 13 seconds for a later one. All five answers are right. The new, smaller views first lost one of the four finds, because
  the right page ranked below 60 others. So a search among scans now checks all 128 candidates before it says that a picture is nowhere.
- *Long TIFF stacks.* Each frame read the list of all frames again, and 900 frames failed after four. The list is now read once
  for each open file. Grouping 60 frames takes 4.5 seconds, before 40.
- *Transparent parts.* `background` in `convert` now fills them in every output format, before only in JPEG.
- *Printing inks.* PDF pictures in Separation and DeviceN colors open with every kind of tint function and up to 32 inks.
- *Damaged files.* 1,800,000 files with random damage in six formats ended in a result or an `ImageError`.
- *Names.* Done, with the promise for saved programs.
- *Repeatable numbers.* [One command](../../benchmark/image-relations/README.md) asks 3,761 fixed questions about `locate`,
  `findCopies`, `compare` and `openView`, lists every miss and compares the result with recorded numbers. It runs once a week on
  GitHub and never on a pull request. That job and its downloads have not run yet.
- *Changes between scans and edited pictures.* `compare` finds 140 of 152 changes, before 128, with 2 wrong places, before 22.
  It misses some single letters and pale marks. Two scans of an almost blank page line up in 3 of 3 tests, before 1.
- *Another photo of the same scene.* A copy that was turned, cropped or put on a page looked the same as another photo of
  the scene. Now blocks of 16 pixels are followed, and `locate` says `variant` and `findCopies` says `separate-shot` when near and
  far things moved by different amounts. On sources that were set aside, `locate` called 22 of 276 such photos a copy, before
  41, and `findCopies` joined 24, before 51. Frames of one burst did not improve: 18 of 48 pass as copies. One of 180 true
  copies is lost.
- *Speed.* A picture that is not among 200 photos takes 1.6 to 1.9 seconds of processor time with an index, before 3.2 to 4.5.
  Six of nine questions stay under 2 seconds. Among 100,100 entries it took 5 seconds on a busy machine.
- *Small photos on pages.* In folders with up to 512 pictures, `findCopies` also looks at a small view of each page. On 60 posters it
  finds 6 of 8 photos, before 2. On 120 pages from sources that were set aside it finds 3 of 8, before 1. A photo that takes about
  a tenth of the page width is still missed.
- *Scanned PDFs.* 38 reports with 2,275 pictures, 770 of them full scans, take 5 minutes for the first question and 1 to 5 seconds
  for each later one, before 176 seconds. All five answers are right. On 304 public pages the search finds 9 of 10 clippings, before 3,
  with 103 seconds of processor time for the first question, before 293. The index keeps a small gray view of each scan, so it grew
  from 10 to 29 MB there. Photos add nothing.

**Small parts of very large pictures, 23 December 2026.** `locate` compared views of 800 pixels, so a detail of a map or
a slide was too small to find. When the first look finds nothing, it now reads the whole once more with up to 20
megapixels, in bands, and searches that in tiles. The check has 38 pictures of 6,900 to 18,400 pixels: surfaces, aerial and
satellite pictures, maps, scans, panoramas and tissue. Half of the pictures were kept apart and looked at once.

| Pictures kept apart | There: found | Wrong no | Unclear | Not there: right no | Wrong yes | Unclear |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Large, before (84 questions) | 1 of 42 | 41 | 0 | 42 of 42 | 0 | 0 |
| Large, after (the same 84) | 39 of 42 | 0 | 3 | 21 of 42 | 0 | 21 |
| Large, after (all 181) | 85 of 91 | 0 | 6 | 47 of 90 | 0 | 43 |
| 1,600 to 7,680 pixels, before (63) | 8 of 35 | 26 | 1 | 28 of 28 | 0 | 0 |
| 1,600 to 7,680 pixels, after (63) | 34 of 35 | 0 | 1 | 28 of 28 | 0 | 0 |

In the pictures used for writing it, 1 of 264 large answers was 56 pixels off on a part of 1,022 pixels and 4 were a wrong `no`, two of them above
the size that the answer names. A part below that size gets `unclear`, also when it is not there. The second look costs about
12 processor seconds on a slide and up to 160 MiB more memory there, 242 MiB more for a progressive JPEG. The aim was 96 MiB.
It does not look for negatives. `findCopies` does not do it, because it would cost seconds for every pair. Its note names
`locate` when a picture has more than 8,192 pixels on a side.

### 11. Grow without weight

Requested by the maintainer on 22 December 2026: the library may become very large, but an app includes only what it
needs, and formats are proven by our own checks instead of by waiting for users.

Measured on 22 December 2026, minified, for browsers:

| An app that uses | Bundler that splits files: first load | One file |
| --- | ---: | ---: |
| `convert` | 112 kB (50 kB gzip), 0.29.0 had 301 kB (133 kB) | 4,553 kB (1,575 kB gzip) |
| `createTools` with JPEG and PNG | | 923 kB (357 kB) |
| `createTools` without any format | | 837 kB (324 kB) |
| `createImageLibrary` with JPEG | | 240 kB (88 kB) |
| `inspect`, `locate`, `openView` or `findCopies` alone | | 4,004 to 4,441 kB (1,354 to 1,527 kB) |

With one creator for each function and JPEG only, the same day:

| One file | Before | Now |
| --- | ---: | ---: |
| `inspect` | 4,004 kB | 230 kB (84 kB gzip) |
| `locate` | 4,138 kB | 483 kB (174 kB) |
| `findCopies` | 4,183 kB | 522 kB (191 kB), 657 kB with PDF |
| `openView` | 4,441 kB | 557 kB (206 kB), 692 kB with PDF |
| `convert` | 4,553 kB | 710 kB (269 kB) |

Since then `locate` and `findCopies` leave out the PNG and JPEG writers of `preview`. They took 404 kB (147 kB) and
447 kB (166 kB).

The finished branch on 23 December 2026, one file with JPEG, gzip: `inspect` 87 kB, `locate` 166 kB, `findCopies` 186 kB, `openView`
211 kB and `convert` 260 kB. The sheet with the answers and the second look at large pictures added about 20 kB to
`locate` and `findCopies`. PDF adds 67 to 70 kB to each. Drawing whole pages is in none of them.

On 23 December 2026 ten bundles were over their limits. Nine are below them again, without a raised limit or a removed
feature: helpers that several files repeated are shared, and code that a bundle cannot reach is no longer in it.

| Bundle, minified | Limit | 0.29.0 | Before | Now |
| --- | ---: | ---: | ---: | ---: |
| Olympus LEXT reader | 293 kB | 288 kB | 296 kB | 65 kB |
| DNG reader | none | | 639 kB | 477 kB |
| JPEG XL specialized APIs | 784 kB | 784 kB | 785 kB | 771 kB |
| All geo readers | 1,019 kB | 1,014 kB | 1,026 kB | 1,018 kB |
| Core execution | 104.0 kB | 104.0 kB | 104.7 kB | 103.7 kB |
| One file with `createTools`, map reader and PNG, gzip | 332 kB | 306 kB | 349 kB | 339 kB |

The last one stayed over 332 kB. It contains `run`, so it needs every step, among them the new comparison, alignment and
sheet. It holds PNG, the map reader and no other format decoder. The maintainer raised its limit to 344 kB the same day.

A bundler that splits files already does the right thing, because formats load on first use. Three things do not scale:

- An app built as one file can choose formats for `convert`, `openImage` and `run` only. The other functions bring every format.
- Limits for bundles that hold everything have to grow with every format. The file with the limits has 57 notes about raises.
- About 80 places in shared code name a format. Two agents who add two formats edit the same files.

The rules:

1. **A format that an app does not use costs it nothing.** No start file of a short function may contain a file of a format.
   A test reads the module graph, so this needs no limit in bytes.
2. **Apps have limits, collections do not.** Limits stay for the start of an app, the core, and each single format. A bundle
   with everything in it is the sum of its parts, and its size is reported.
3. **One-file apps choose functions and formats.** Every short function can be made with given codecs and readers, and a
   function that the app does not import is left out.
4. **A format describes itself.** What shared code must know about a format is a property of its codec or reader. A test
   lists the places that still name a format, and the list can only get shorter.
5. **Heavy data stays outside.** Fonts, large tables and models never go into the core package. They become a package of
   their own or a file that the app passes in.

#### When a format is stable

A format leaves the experimental state when a script says so, not after a waiting time. It checks:

| Check | Passes when |
| --- | --- |
| Independent software | Pixels agree with another program on every supported variant, or each difference is explained |
| Real files | At least 20 files from at least 5 different writers open, or end in an error that names the missing feature |
| Damaged files | 200,000 damaged files end in a result or an `ImageError`, within the limits for time and memory |
| Regions | Any region has the same pixels as the same part of the full picture |
| Limits | Sizes from a header are checked before memory is taken |
| Browsers | The same files give the same pixels in Chromium, Firefox and WebKit |
| Claims | Every supported variant in the guide has a test |
| Review | An outside review by area has no open defect |

PSD, DNG, OpenEXR, HTJ2K and PDF went through it on 23 December 2026 and passed. `allCodecs` contains PSD
since then. HEIC stays opt-in because of patents, whatever this table says.

#### Results of the format check

[Run the check](format-check.md) on the materialized files. The first run added five scan line images
from [OpenEXR](https://github.com/AcademySoftwareFoundation/openexr-images/tree/e38ffb0790f62f05a6f083a6fa4cac150b3b7452/ScanLines).
It also added seven streams from [OpenHTJ2K](https://github.com/osamu620/OpenHTJ2K/tree/dd0d5444f7116ae58e6fdf036681091cf1229cd2/tests/data).
Both sets use BSD-3-Clause. Five streams vary the profile of one picture.

The new PSD, OpenEXR and HTJ2K runs use the [file sets listed here](format-check.md#file-sets).
They count the files available for this run. The two extra sets above were unavailable.
The tables count distinct files by SHA-256. Writer counts use metadata and records of how
the samples were made. A name can be absent or wrong. Regions count five seeded crops per plane at every exposed level.
Browser counts compare each of Chromium, Firefox and WebKit to Node. Limits give the
extra peak resident bytes for a width near one billion. The limit is 67,108,864 bytes.
The last run used the final code. All five formats pass every row.

##### PSD and PSB

| Check | Result | Numbers | Date |
| --- | --- | --- | --- |
| Independent software | Passed | 46 of 46 explained. 17 exact, 18 more within one unit. Alpha exact throughout | 2026-12-23 |
| Real files | Passed | 28 opened. Photoshop, Illustrator, GIMP, ImageMagick and psd-tools | 2026-12-23 |
| Damaged files | Passed | 200,000 files, 97,041 opened, all others ended in an `ImageError` | 2026-12-23 |
| Regions | Passed | 230 of 230 across 46 planes and levels | 2026-12-23 |
| Limits | Passed | 770,048 bytes | 2026-12-23 |
| Browsers | Passed | 28 of 28 in each | 2026-12-23 |
| Claims | Passed | 37 named cases passed | 2026-12-23 |
| Review | Passed | Cleared, see [the last outside review](#last-outside-review) | 2026-12-23 |

[All 41 original comparisons](format-check.md#psd-differences) include checks against
ImageMagick, GIMP or LittleCMS. Opening a layer keeps its opacity and fill separate.
ImageMagick wrote a merged picture with three ZIP streams. Each expands to 899 bytes.

##### DNG

| Check | Result | Numbers | Date |
| --- | --- | --- | --- |
| Independent software | Passed | 32 of 32 sensor planes exact with tifffile. All 28 raw pictures within one level per channel at 1,089 points each. An earlier run had 5 more files with the same result | 2026-12-23 |
| Real files | Passed | 28 opened. Six writers by software or maker, HDR+, Apple, Leica, Ricoh, Adobe DNG Converter and Pentax | 2026-12-23 |
| Damaged files | Passed | 200,000 files, 124,764 opened, all others ended in an `ImageError` | 2026-12-23 |
| Regions | Passed | 160 of 160 across 32 planes and levels | 2026-12-23 |
| Limits | Passed | 946,176 bytes | 2026-12-23 |
| Browsers | Passed | 28 of 28 sensor grids in each | 2026-12-23 |
| Claims | Passed | 13 named cases passed | 2026-12-23 |
| Review | Passed | Cleared, see [the last outside review](#last-outside-review) | 2026-12-23 |

HDR+ counts once across phones. Four additional CC0 files cover Pentax K-50,
Apple ProRAW and the same Canon exposure converted by Adobe with lossless and lossy JPEG.

The previous mean difference from LibRaw passed only 14 of 29 pictures. It mixed
camera exposure and tone choices with decoding errors. On the merged dusk photo,
LibRaw with automatic brightening off averaged 37.8 out of 255. The preview averaged
97.1. The file specifies +2.05 EV and a gain map. At the crop center the stored
sample is 1144. After calibration and demosaicing the camera values are 0.00831,
0.01245 and 0.00734. With white balance, the color matrix and exposure, linear
sRGB is 0.10493, 0.04907 and 0.04231. Both calculations give RGB 91, 63, 58.

The new check uses [the file tags and an independent calculation](format-check.md)
to test raw development. It checks the crop dimensions and samples all four edges.
Clipping above white before demosaicing fixed errors up to 36 levels on the Leica
M10. Radial shading correction fixed errors up to 35 and 15 on two iPhones.

We also compared all 33 pictures side by side with LibRaw and the 24 available
previews. The default can use a smaller JPEG to guide exposure. On 156 by 120 RGB
thumbnails the mean brightness differed from the preview by 1.75 levels on average
and at most 8. The dusk photo averaged 104.3. Some shadows are lighter and some
colors less vivid. Camera tone curves, local edits and profile look tables can differ.
Use the raw reader for the recorded exposure alone.

An outside review on 23 December 2026 compared 30,600 developed values of 40 generated pictures with NumPy, SciPy
and Pillow, and 27,740 stored samples of two real files with tifffile. All agreed. It also built previews of other
pictures that passed the brightness check. The check now samples even and odd rows, uses a grid of 16 by 16 areas
and compares their order from dark to light. In 23 files the preview of the photo agreed by at least 0.912. Among 502 wrong
pairs the highest was 0.726. The limit is 0.9, and a preview that fails leaves the recorded exposure. The report does
not say how much the brightness changed.

##### OpenEXR

| Check | Result | Numbers | Date |
| --- | --- | --- | --- |
| Independent software | Passed | 58 exact. Imagecodecs checked 48 floating point channels and 4 UINT channels. OpenEXRCore checked 6 channels in two files with subsampling | 2026-12-23 |
| Real files | Passed | 19 opened and 2 named deep data. FFmpeg, GIMP, ImageMagick, imagecodecs and the OpenEXR tiled RGBA writer | 2026-12-23 |
| Damaged files | Passed | 200,000 files, 46,265 opened, all others ended in an `ImageError` | 2026-12-23 |
| Regions | Passed | 2,490 of 2,490 across 498 planes and levels | 2026-12-23 |
| Limits | Passed | 761,856 bytes | 2026-12-23 |
| Browsers | Passed | 19 pixel matches and 2 matching refusals in each | 2026-12-23 |
| Claims | Passed | 6 named cases passed | 2026-12-23 |
| Review | Passed | Cleared, see [the last outside review](#last-outside-review) | 2026-12-23 |

##### HTJ2K

| Check | Result | Numbers | Date |
| --- | --- | --- | --- |
| Independent software | Passed | OpenJPEG matched 14 reversible files exactly. All 9 irreversible files differed by at most one sample unit | 2026-12-23 |
| Real files | Passed | 23 opened and 1 named Part 2 extensions. OpenJPH, OpenHTJ2K, Grok, Kakadu and a Python tile writer | 2026-12-23 |
| Damaged files | Passed | 200,000 files, 48,696 opened, all others ended in an `ImageError` | 2026-12-23 |
| Regions | Passed | 655 of 655 across 131 planes and levels | 2026-12-23 |
| Limits | Passed | 1,167,360 bytes | 2026-12-23 |
| Browsers | Passed | 23 pixel matches and 1 matching refusal in each | 2026-12-23 |
| Claims | Passed | 10 named cases passed | 2026-12-23 |
| Review | Passed | Cleared, see [the last outside review](#last-outside-review) | 2026-12-23 |

The Python writer sets the headers, tile order and quality layers. It uses OpenJPH
packets, so the set covers four block encoders. The first run also checked profile
0x4003 in cpf_0000.j2c. All six levels agreed with its four companion streams.

##### PDF

| Check | Result | Numbers | Date |
| --- | --- | --- | --- |
| Independent software | Passed | Poppler agreed on 27 inventories, 6 masks, 21 of 21 first figures and 10 of 10 first scans within tolerance | 2026-12-23 |
| Real files | Passed | 27 opened, 9 producers | 2026-12-23 |
| Damaged files | Passed | 200,000 files, 31,660 opened, all others ended in an `ImageError` | 2026-12-23 |
| Regions | Passed | 470 of 470 across 94 planes and levels | 2026-12-23 |
| Limits | Passed | 1,908,736 bytes | 2026-12-23 |
| Browsers | Passed | 21 pixel matches and 6 files without figures in each | 2026-12-23 |
| Claims | Passed | 23 named cases passed | 2026-12-23 |
| Review | Passed | Cleared, see [the last outside review](#last-outside-review) | 2026-12-23 |

The limit for JPEG remains three levels. All 573 channel errors above it in the
rotated NASA scan were in the last column, x = 2381. The 4:2:2 interpolation used
padding after chroma sample 1190. JPEG T.81 defines the component dimensions
from the frame size and sampling factors. It leaves the choice of upsampling
filter to the decoder. Repeating the last visible sample agrees with Poppler and
Pillow. The maximum fell from 6 to 3 and the mean from 0.00454 to 0.00425.
The PDFBox CMYK figure still agrees within one, with identical alpha.
One inventory needed a longer local timeout for pdfimages.

We checked all pages of 38 additional reports, including 11 files already in the
primary set. These counts are separate. Of 2,275 figures, 1,730 lossless figures
matched pdfimages exactly after setting hidden colors to white. All 224 masks
matched. JPEG differed by at most three levels on 82 figures and JPEG 2000 by
at most one on 462. These differences come from transform and color rounding.
Nine Lab JPEGs needed the PDF white point, integer inverse transform and the
same edge rule for subsampled RGB. They now differ by at most one. One DeviceN
figure uses a tint function the reader cannot apply. It asks for a PDF program.

All 679 scans met the mean limit of five against `pdftoppm -cropbox`. The worst
mean was 4.667 on a white CalGray page. The reader and pdfimages give RGB
255, 255, 255. The page renderer gives 255, 249, 247. A synthetic white page also
shows a tint with CalGray and none with DeviceGray. On layered pages the two
renderers sample fractional edges differently. Individual high contrast pixels
can differ by 250 levels. The figure and mask checks compare pixels before placement.

An outside review on 23 December 2026 checked 475 pages and 1,814 placements of 11 files with Poppler. All agreed. Of 29
generated pages, 24 agreed with Poppler. The other five were one-bit strips, an Indexed picture, a tiny picture in an
object stream, two strips and a hybrid file. Ghostscript matched all five exactly. The hybrid file broke the
rules for its table. It is now laid out as Word writes it, and Poppler reads it too.

##### Last outside review

Two reviewers who did not write the code read it again on 23 December 2026, after the work against hostile files was
merged. They fixed what they could prove with a failing test. What they left open is settled here. A third
reviewer read those last changes and cleared all five formats on the same day.

| Format | Checked | Found and fixed | Left open, and the decision |
| --- | --- | --- | --- |
| HTJ2K | 95 streams from OpenJPEG, OpenJPH and FFmpeg, 6.2 million samples equal | Empty packets with an end marker, later layers without new bytes, a source that uses its buffer again | A region of interest in HT files. None of the three programs could verify the pixels, so the reader now refuses it with a message |
| OpenEXR | 2.0 million samples in 256 reads equal to OpenEXR 3.5.4 | Output after a cancelled read | Nothing |
| PSD | 144 masks, 6 modes and depths, GIMP and indexed files | Wrong colors from a source that uses its buffer again, readers left open after a cancel | The run with extreme values had stopped early. It was run again, see below |
| DNG | 28 camera files against tifffile | Output after a cancelled read | The brightness of a developed raw photo, see below |
| PDF | 27 files with 867 pages and 2,241 placements against Poppler, 1,440 reads against the code before | Smaller pages that lost a strip or mixed hidden colors into the ink, output after a cancelled read | Memory and time of smaller pages, see below |

- **Brightness of a raw photo.** A small preview inside the file can still guide the brightness when its light and dark areas
  have the same order. The reviewer built a preview of another picture that passes, and recommends the recorded exposure as the
  default. We keep the guide. It is used in 14 of our 28 camera files, and in all of them the preview shows the same photo. The mean
  brightness is then within 7 of 255 of the camera's own picture. With the recorded exposure alone it is off by 4 to 88. The report says
  that another picture can pass, and `dng-raw` gives the recorded exposure. The gain is not reported. It is known only after
  the pixels were read.
- **Smaller PDF pages.** A check across the page missed one word. At half size the largest error on the word
  was 67 of 255, even though the page average was below 0.1. The reader now applies the JBIG2 mask to the ink
  and paper at full size before averaging. On NIST FIPS 81 page 4, Papuan I page 45 and Papuan II page 36,
  all 17,338,110 color values at half, quarter and eighth size matched the rounded averages of the full pages.
  In separate Node.js 26 processes, NIST at eighth size took 2.54 seconds and 262 MiB peak RSS.
  With the earlier check it took 0.78 seconds and 136 MiB.
  A search in two such reports with 112 pages takes 47% more processor time, 238 in place of 162 seconds. Most of it goes into
  ink that the mask hides. When the finest detail of the ink is empty, a reader could keep it at half size and calculate
  only the visible pixels. That would be exact too, with a quarter of the memory. It is not built.
- **Extreme values in every field.** Ten small PSD and DNG files got extreme values at each of their first 6,000 bytes. The list has
  413,659 changes. All of them were tried on 23 December 2026. Nothing was found.

### 12. Checks that follow the change

Requested by the maintainer on 22 December 2026, to be done before the pull request opens: a change that never touches
JPEG XL or PDF code must not run their tests.

`scripts/ci-scope.ts` allows a short list of paths and runs everything for all others. Every file in `src` that is not a
codec, `package.json`, every script, every generated file, and every renamed or deleted file is outside that list. Measured on 710 test
files of the fast tier with 2,452 s of test time:

| How the tests are chosen | Last 22 pull requests | Last 209 commits |
| --- | --- | --- |
| Today: allowed paths | all 22 ran everything | 153 ran everything |
| Import lists | not better for large pull requests | a typical commit runs 24.7% of the test time |
| What each test really read | not better for large pull requests | a typical commit runs 4.3% of the test time |

Import lists are too wide, because one short function can load every format. So each check is recorded while it runs: the
modules it loaded, the files and folders it read, and the programs it started. The result of a check can only change
when something that it read changes. This also holds for new files, because folders and searches are recorded, and for
missing files, because questions for them are recorded.

The design:

1. **One recorder for every kind of check**: test files, browser test files, codec corpus runs, package and integration checks.
   A check has a name and the list of what it read.
2. **The list is made on `main`** by the first full run, and brought up to date after each merge. The nightly run uses larger
   inputs, so it does not change the list. The list is stored in the cache of Actions, not in the repository. Pull requests only read it, so a pull request from a fork cannot change it.
3. **A pull request compares itself with the commit of that list** and runs the checks whose files differ. Types, style and
   generated files are always checked, because that takes about a minute.
4. **Some files select everything**: the lock file when a dependency changed, the test and compiler settings, the Node version, and the
   recorder itself. A changed version number alone does not. Without a list, everything runs.
5. **The nightly full run is the safety net.** A failure there that the selection had missed counts as a defect of the
   selection and gets a test.
6. **The log says why.** For each check it names the changed file that selected it, and it lists what was left out.

Done when:

- Ten faults put into different source files on purpose are each found by the selected tests, and no test that fails in the full run was
  left out.
- A change in the PDF reader runs no JPEG XL test, no codec corpus and only the browser tests that open a PDF, and the other
  way round.
- A pull request with a small change is done in 5 minutes. PR 117 took 7.5 minutes on 38 jobs.
- Large and shared changes still run everything that they can reach, and the nightly run still covers all of it.

Built on 23 December 2026. The [CI guide](../ci.md) explains it. Measured with 710 recorded test files and 49 of 182 browser specs:

| Edit | Test files | Test time | Browser specs |
| --- | --- | --- | --- |
| A word in `docs/pdf.md` | 1 | 1 s | 0 |
| `src/readers/pdf/pages.ts` | 15 | 110 s | 6 |
| `src/copies/search.ts` | 14 | 79 s | 4 |
| `src/codecs/jpegxl-decode.ts` | 123 | 803 s | 14 |
| Style in the homepage | 4 | 3 s | 1 |
| `src/errors.ts` | 652 | 2,041 s | 47 |

Before, each of these edits also ran every browser spec in three browsers. A second agent then tried to break the selection with
28 real edits and repaired seven holes. A damaged, missing or incomplete list runs everything. Not proven yet: the cache, the
recording inside the browser containers and the first list on `main`. These need a real run on GitHub. The first pull
request and the first push to `main` still run everything.

### 13. Agents find the library

Agents that have the package installed often do not open it. In one attempt the agent saw `purejsimage` in `package.json`, wrote
that no matcher was installed, and built its own. Four places now lead to the same guide:

| Place | Who meets it | What it does |
| --- | --- | --- |
| [Skill](https://github.com/PureJsImage/skills) | An agent with an image task | Says when to use the library, then sends the agent to the guide of the installed version |
| Line in `AGENTS.md` or `CLAUDE.md` | An agent in a project without the skill | The same in one sentence |
| `AGENTS.md` in the npm package | An agent that has opened the package | The calls of exactly this version |
| README, agent guide, `llms.txt`, homepage | People, and agents that read the web | Name the skill, the line and a prompt for one task |

- The skill holds the reasons to use the library and a few short recipes. Facts that change with a version stay in the package, so there
  is one place to correct.
- How often an agent opened the guide for requests that fit. The new tasks are to find copies, compare, look at large pictures and
  read PDF figures. The last set was put aside while the descriptions changed.

  | Requests that fit | Skill 0.1.0 | One skill, new description | Three skills | The line |
  | --- | --- | --- | --- | --- |
  | Claude Code, tasks of 0.29.0 | 27 of 30 | 9 of 10 | 8 of 10 | 10 of 10 |
  | Claude Code, new tasks | 3 of 20 | 20 of 20 | 9 of 10 | 10 of 10 |
  | Claude Code, new tasks set aside | 8 of 20 | 16 of 20 | 8 of 10 | 10 of 10 |
  | Codex, tasks of 0.29.0 | 22 of 30 | 7 of 10 | 10 of 20 | 9 of 10 |
  | Codex, new tasks | 1 of 10 | 2 of 10 | 14 of 20 | 9 of 10 |
  | Codex, new tasks set aside | 4 of 10 | 4 of 10 | 19 of 20 | 10 of 10 |

  For requests that do not fit, 0.1.0 opened for 2 of 30 and the new description for 1 of 10, both in Claude Code with the tasks of
  0.29.0. With the line, agents also read the guide for 15 of 30 (Claude Code) and 9 of 30 (Codex) requests that do not need it.
- The line works best in both clients. Codex shows only the names and paths of skills at the start, so the name matters more than the
  description there.
- Decided: version 0.2.0 has three skills in one plugin, `image-processing-with-purejsimage`,
  `find-and-compare-pictures-with-purejsimage` and `extract-pictures-from-pdf-with-purejsimage`. The package name is always part of a
  skill name, so people see which library they get. In Codex the general skill opened for 10 of 20 fitting requests with the
  package name and for none of 20 as `convert-resize-and-inspect-images`. The limit of 27 of 30 is not reached yet: Claude Code 25 of 30,
  Codex 43 of 60.
- In the agent test of milestone 8 with Claude Code, 12 of 40 attempts ran the library when it was only installed, 39 of 40 with the
  line and 38 of 40 with the three drafts. That is about the tool an agent takes. Right answers were 39 or 40 of 40 in all three.
- Public today: one skill, version 0.1.0 at `e858cb6b`, for 0.29.0. The three drafts are not public.
- The recipes of the skill pass with the package of this branch, in Node.js and Chrome.
- The skill learns to find copies, compare, look and read PDF pictures after these functions are on npm.
- [Issue 118](https://github.com/PureJsImage/PureJsImage/issues/118) has the rollout plan and the state of each directory.

Done when: the agent test has a group with the skill, the skill has the tasks of this release, and each directory of the plan has a
submission or a reason to leave it out.

## Changes to earlier plans

- "PDF input" is listed under what [image programs](image-programs.md) leaves out. It is reopened for
  the pictures inside a PDF. Rendering text and drawings stays out.
- `perceptualHash` stays as it is. It becomes the first step of `findCopies`.
- The block `match`, which resamples by known positions, keeps its name. `locate` finds positions.

## Left out

- Choosing the best photo of a group, and any judgment of beauty.
- Running or calling a model, text recognition, and an MCP server beyond the notes in the package.
- Depth maps and other extras of HEIC. HEIC stays experimental and opt-in.
- Removing print that shows through from the back of a page.
- A layer editor, and GPU code across the library.
- Finding the same person, or the same object from another side. `locate` finds the same picture.

## Risks

| Risk | What we do |
| --- | --- |
| Limits tuned on the pictures that we measure | One third of the sources is set aside before the work starts |
| The index grows too large for big collections | 19 kB per picture now. The lookup reads from the file and has a fixed memory limit, see milestone 4 |
| Many good parts that do not fit together, or that no agent finds | The test of all pairs in milestone 9, and the free choice group in milestone 8 |
| Repeated patterns give a wrong place | Compare the pixels, and answer `unclear` when two places fit |
| PDF files are hostile input | Limits for objects, depth, stream size and decoded pixels, and the fuzz test that codecs have |
| Vendor limits change | One dated table, and `maxEdge` and `maxTokens` for the caller |
| Many functions at the root | Three new names: `locate`, `openView` and `findCopies`. A `collection()` object was considered and left out, because an index file and addresses do the same. `compare` and PDF pages need none. The import stays under its size limit |

## Open for the maintainer

1. The names `locate`, `openView` and `findCopies` on the root import.
2. `compare` with `align: 'auto'` in place of a new function for changes.
3. `convert` refuses PDF pages with text or drawings, and takes their figures one by one.
4. Real files for PSD, OpenEXR, DNG and HTJ2K, under licenses that allow tests.

## Progress

- [x] 1: right answers and findable functions
- [x] 2: `locate` and its test set. One pair takes 0.5 to 0.6 seconds, a little over the aim
- [x] 3: `openView`
- [x] 4: `findCopies` and `compare` with `align`. Bursts of a still scene without capture times can pass as copies
- [x] 5: pictures of a PDF. Figures with a mask, about half of those in papers, are laid on white. One title page of 17 was straightened to 0.25 degrees, and large scans as PNG need a sink
- [x] 6: PSD, HTJ2K, OpenEXR and DNG. All four are stable since 23 December 2026
- [x] 7: three website tools
- [x] 8: proof. Clearly more right answers on the 40 older tasks, and hardly a difference on the 20 new ones
- [x] 9: everything works with everything. Agents solve the example with the packed guides, but three of seven did not notice the library
- [x] 10: polish before the release. Known misses are listed there
- [x] 11: grow without weight, and the stable check. PSD, DNG, OpenEXR, HTJ2K and PDF passed every row
- [ ] 12: checks that follow the change. Built and tried with 28 edits. The cache and the first list on `main` need a real run on GitHub
- [ ] 13: agents find the library. The three skills are drafted and tested in Claude Code. They can go out after these functions are on npm
