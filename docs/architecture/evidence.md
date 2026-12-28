# Answers that can be checked: the plan after 0.31

Status: being built on the local branch `inprogress-32` since 26 December 2026. The maintainer agreed to the order.
Names of functions, options and commands are starting points. The [progress list](#progress) says what is finished.

It builds on [cite and agents](cite-and-agents.md) and [find, compare and read](find-compare-read.md).

## Summary

An agent can get an answer out of a file. The person who asked still has to trust it. After this plan the answer comes
with the place it was read from, the value that stands there, and a command that checks both again. This works for one
file and for a folder of them.

| Part | What a user gets |
| --- | --- |
| [0. Clean up](#0-clean-up) | The fixes that are waiting, one roadmap, the larger test corpus |
| [1. The file says what you can do](#1-the-file-says-what-you-can-do-with-it) | `inspect` names each operation that fits the file, with a command that runs |
| [2. Evidence](#2-evidence) | Values, citations and a report for a folder of files, and one command to check them all |
| [3. Be there when the agent starts](#3-be-there-when-the-agent-starts) | PureJsImage in the notes, tools and sandboxes that agents already have |
| [4. Compare with other readers](#4-compare-with-other-readers) | Wrong pixels are found by a nightly run, before a user finds them |
| [5. The large experiment](#5-the-large-experiment) | Published numbers on where the library helps and where it does not |

Part 2 is the main work. Parts 3 and 4 run next to it.

Three requests decide whether part 2 is finished. An agent must be able to answer each one from start to end:

1. Check these equipment test reports. Find each device over its power limit. Give me a table with the value, the limit,
   the page and the evidence.
2. Which places of this Raman map have a peak ratio above 1.5? Show the spectra, the positions and the calculation.
3. Which product photos changed between these two versions of our catalog?

## What was measured

| Question | Result | Source |
| --- | --- | --- |
| Does the library help in a box without a network? | 78 of 80 right with it, 63 of 80 with common tools | [40 tasks](../../benchmark/agent-tasks/results/2026-12-23-earlier-tasks.json) |
| Does it help when any npm package can be installed? | Not shown. 59 of 60 right, and nobody used it | [Discovery](../../benchmark/agent-tasks/results/2026-12-24-discovery.json) |
| Do agents find it? | 0 of 60 | The same run |
| Do agents use it when it is installed? | 12 of 40, and 39 of 40 with one line in the project notes | [20 tasks](../../benchmark/agent-tasks/results/2026-12-23-find-compare-read.json) |
| Are rows and headings of real PDF tables right? | 7 of 59 at the first look, 8 more with extra words, 37 with a note, 7 wrong without a note | [Citations](cite-and-agents.md#how-often-the-row-and-the-headings-are-right) |
| How many PDF pages have no stored words? | 94 of 534 pages of public filings | [Citations](cite-and-agents.md#what-was-measured-before-the-work) |
| What does it cost to open a file again for each command? | 40 to 210 ms more than starting the program | Below |

Three conclusions follow.

- **The gain in right answers comes from closed boxes.** In the box without a network, common tools lost ten tasks to the
  library. Six of these ten were also in the discovery run. Agents that could use npm solved all six, with one attempt
  each. More formats alone will not change that. An answer that can be opened and checked again is something that an
  agent does not get from `npm install sharp`.
- **Wrong without a note is the number to lower.** A note costs a look at a small picture. A wrong row without a note
  ends up in a table. In a later run of 18 of the 59 values with 0.31.0, more were right, and wrong ones without a note
  went from 1 to 5.
- **A session that stays open is not needed in a shell.** On 26 December 2026, with 0.31.0 and Node.js 26, starting
  the program took 38 ms. `inspect` took 77 ms for a WDF file of 2 MB and 216 ms for a PDF of 9 MB. `text` for one page
  of that PDF took 246 ms. A step of an agent takes seconds. In code, `openInspection` and `openView` keep a file open
  already, and a point then takes 0.3 ms.

## 0. Clean up

- [x] The fixes of [pull request 136](https://github.com/PureJsImage/PureJsImage/pull/136) are on `main`. Several of them
      correct wrong pixels that came without an error, in HDF5, TIFF and WebP. They go out with this release.
- [x] The corpus cases that were collected for 0.29 to 0.31 are merged
      ([corpus pull request 9](https://github.com/PureJsImage/PureJsImage-corpus/pull/9)).
- [x] `check:pictures` of the corpus with the current build: 211 of 217 pictures match the other decoders. Three 12-bit
      JPEG 2000 files differ by less than half a step, because `toRaw()` gives 8 bits. One JPEG XL file with a spot color is
      refused. Two maps differ in the next point.
- [x] `metadata().frames` counted the smaller copies in a TIFF as frames. A map with one picture and seven smaller copies
      said 8. It now says 1, by the same rule as `inspect`, and `resolutionLevel` selects a copy.
- [x] `inspect` left out the unit `cm⁻¹` of Raman files, because its list of allowed characters had `²` and `³` and not
      `¹`. The thermal radiance bands of Landsat lost their unit too. Both are given now.
- [x] The PDF skill explains `cite`, on a local branch of the skills repository. It is published after the release.
- [x] Browser tests that failed now and then. Part of it was a fault of the pages: a sample that arrived late replaced the file that
      a person had chosen, in three pages, and the result of the last file stayed while the next one loaded. Both are fixed.
      WebKit also lost the upload of a folder in 1 or 2 of 100 tests. The 4D-STEM page needs 0.25 s for its first map instead of 0.55 s.
- [x] One roadmap. [`ROADMAP.md`](../../ROADMAP.md) went from 808 to 201 lines after a check of 179 items against the code:
      117 were done, 53 are open and 9 were dropped. Each older plan says at its top what became of it.

## 1. The file says what you can do with it

Today there are two systems, and an agent has to know both. `purejsimage blocks` lists the steps of
[image programs](../blocks.md). Peak ratios and vegetation indexes belong to [measurements](../measurement-workflow.md),
with their own requests and plans. For the wood sample, `inspect wood.wdf` offers `preview`, `point` and `extract`. Only
`inspect --reader wdf --input wood.wdf` says that a peak ratio is available. An agent that takes the short command writes
its own spectral analysis.

- `inspect` lists the operations that fit this file, from both systems, and the ones for its type: `text` and `cite` for
  a PDF, `copies` for a folder, a peak ratio for a spectral axis with a unit.
- Each entry has a name, one sentence, and a command that runs as it is printed, with real axes and values of this file.
- An operation that would fit but cannot run says why, such as an axis without calibration.
- The list stays short. The full parameters stay in `purejsimage blocks NAME` and its counterpart for measurements.
- The two systems stay as they are inside. Joining them is a larger change and needs its own reason.

Done when:

- A test runs each printed command for one file of each family, and each one ends with a result.
- A fresh agent with only the output of `inspect` gets the peak ratio of the wood sample in 9 of 10 attempts.
- The output for a plain JPEG grows by at most 300 bytes.

Measured on 26 December 2026, with 10 fresh GPT-6.1 Terra agents in each group. Each one got the task and what `inspect wood.wdf`
prints:

| Build | Right | Commands | Time | Tokens read |
| --- | --- | --- | --- | --- |
| This branch | 10 of 10 | 2 | 21 s | 46,000 |
| 0.31.0 | 10 of 10 | 8 | 87 s | 152,000 |

The numbers in the last three columns are medians. The printed command saves work and tokens. It did not add right answers here,
because agents with 0.31.0 read the documentation or the bytes and wrote the calculation themselves.

## 2. Evidence

The order is part of the plan. Each step gives the next one something to check itself with.

### 2.1 The test set comes first

- 20 to 30 tasks around the three requests above, with a script that scores each answer. At least a third of them can be
  answered well without us.
- Tables of real documents with known rows and headings: at least 300 values from at least 100 documents. Two readers
  who do not see each other's answers label each value from the picture of the page. A third decides where they differ.
- Half of the documents are set aside. Agents that write the code do not open them.
- One set is public, with its files listed by address and hash. The other set is from the private collection of public
  filings. Only counts of it are published.
- Run the tasks with 0.31.0 before any code is written. That is the number to beat.

First count with 0.31.0 on the open halves, on 26 December 2026. The held halves have
labels too, 341 private and 119 public values, and are not counted yet. Each template counts once, because
15 of the 114 private pages come from one template that the library reads well.

| Table values with headings | Private set, 146 values | Public set, 62 values |
| --- | --- | --- |
| Exactly right | 52% | 68% |
| Right, with more words than needed | 14% | 4% |
| Not right, with a note | 22% | 13% |
| Wrong without a note | 10% | 11% |
| Not found | 2% | 4% |

- The public set has 60 reports of USGS, NIST, NASA and NTSB, drawn at random from their catalogs. 30 of them are open.
- Two GPT-6.1 Terra readers agreed on 324 of 342 private values and on 94 of 96 public ones. A third reader decided 17 more private values and the
  last 2 public ones. A check by eye of 31 agreed table labels found no mistake, and one that is a matter of taste.
- The first script cut numbers at spaces and asked for `798` where the page says `1 798`. `cite` was right to refuse that. Such numbers are
  now asked for as a whole, and 12 parts of telephone numbers are left out.
- Headings are the weak point of the public tables, and rows that need two names are the weak point of the private ones.
- [x] A page with a large vector drawing took 11 to 21 seconds for one citation, and a map of the public set 35 to 40. The map now takes
  8 to 10, and its peak memory went from 531 to 403 MB. On 882 labeled values of four sets, every answer is the same as before
  except two on that map, which now fits into the memory limit as a whole.

The [24 tasks](../../benchmark/evidence/README.md) were tried once in each group before the first run, to find unclear tasks. These
tries do not count.

- Eight tasks were unclear or had a wrong answer, and are corrected. Three did not say which values they want. Three did not
  say how large a picture must be. In two of them a "different" photo was a crop of the old one, and `findCopies` found that. A third
  task had the same flaw, and no agent had stumbled over it.
- The library drew photos of a PDF page up to 1 pixel beside their place. Two equal pages then looked changed. This is corrected: the
  shift is below 0.01 pixels.
- `inspect` gives the place of a PDF figure as a matrix and does not say that it counts from the top of the page. An agent
  turned it around.
- Agents write `view --out`, and the flag is `--output`. They call `copies` with two files, and it takes one folder.
  One saved the sheet of `look()` as its proof, because the name does not say that it shows every step.
- Common tools solve most of these tasks as well as the library does. The first run has to show where it helps.

First run, 26 December 2026, with GPT-6.1 Terra. 24 tasks, three attempts in each group. The table gives right answers, median time and
median tokens:

| Tasks | Common tools | With 0.31.0 |
| --- | --- | --- |
| Reports (10) | 30 of 30, 38 s, 85,000 | 30 of 30, 51 s, 138,000 |
| Measured data (7) | 20 of 21, 40 s, 64,000 | 21 of 21, 73 s, 194,000 |
| Pictures (7) | 20 of 21, 53 s, 115,000 | 19 of 21, 81 s, 276,000 |
| All | **70 of 72** | **70 of 72** |

- The library does not help this agent to give more right answers on these tasks, and it costs about twice the tokens. We
  say so wherever we name this test.
- The tasks are too easy to tell the groups apart. The reports are made by one program each, have their words stored and are short.
  The next tasks have to use real reports, scanned pages and whole folders.
- One miss came from the library. `inspect` counted the place of a PDF figure from the top of the page and did not say so, and the
  agent turned it around. It now gives the region of each figure in the pixels that `cite` and `view` take.
- In the other miss the agent compared 24 photos by eye and took an unchanged one for edited. In all three attempts at that task it
  looked at every photo, though `copies` and `compare` can tell them apart. No command takes two folders or two files and lists what
  changed. Part 2.7 has to do that for pictures too.
- The check of the pictures refused one right answer of the common tools, because a line of the table lay right beside the box. It is
  corrected, all 144 answers were scored again, and only this one changed. `limits.ts` now tries such cuts.

[Eight more tasks](../../benchmark/evidence/README.md#the-tasks) cover whole folders, long lists, catalog editions, corrected readings,
scanned pages and a Raman map with 30,000 places. The scorer counts items found, false answers and wrong places separately.
The first trial above covers only the original 24 tasks.

First run of the eight, 27 December 2026, GPT-6.1 Terra, one attempt in each group, with the branch as it was that day. Right answers, time and tokens:

| Task | Common tools | With this branch |
| --- | --- | --- |
| `standby` | right, 117 s, 364,000 | right, 134 s, 600,000 |
| `four-labs` | right, 35 s, 98,000 | right, 101 s, 256,000 |
| `long-list` | right, 83 s, 341,000 | right, 69 s, 226,000 |
| `new-edition` | right, 67 s, 190,000 | 32 of 33, 94 s, 279,000 |
| `corrected` | right, 57 s, 152,000 | right, 134 s, 344,000 |
| `big-map` | right, 46 s, 109,000 | right, 33 s, 99,000 |
| `mixed-folder` | right, 41 s, 114,000 | 33 of 34, 59 s, 200,000 |
| `scans` | right, 53 s, 139,000 | right, 165 s, 840,000 |
| All | **8 of 8**, 499 s, 1,506,000 | **6 of 8**, 789 s, 2,843,000 |

One attempt says little about chance, and the transcripts say a lot about the reasons:

- The common tools were Poppler, Tesseract, NumPy and Pillow, all installed. On such a machine this agent does not need us for these tasks.
- An agent reads the whole folder first. `text` took one page of one PDF per start, so 60 reports were 60 starts and 30 scanned pages were 30 more.
- `compare` named a product by its price, which had changed. The agent matched the products by hand and forgot one photo.
- `text` showed `6.16 5.44` and did not say that a line runs through `6.16`. `cite` knows that.
- The header of each page became a heading of the table in the parts list, so every page got columns of its own. The headings stand only on
  the first page of a section, and the next pages did not get them.
- In `mixed-folder` both groups used Tesseract. One caption under a micrograph was not read, and only the agent with common tools looked at all micrographs in one sheet.
- In `big-map` the agent did not use our ratio command. It read the source of our WDF reader to learn the format, and calculated in
  Python. The command would have found 728 places instead of 726, because it checks only the channels in the four windows. The task rejects a place when any
  channel of its spectrum is saturated or missing. It also could not list the highest ratios first.
  Both are possible since then: the command gives the 726 places and the 273 without a usable ratio, equal to NumPy, in half a second.

A second look the same day, after the merge of `text` for whole folders, one attempt with this branch only. It shows a direction, and no more:

| Task | Before | After |
| --- | --- | --- |
| `corrected` | right, 134 s, 344,000 | right, 57 s, 252,000 |
| `four-labs` | right, 101 s, 256,000 | right, 48 s, 129,000 |
| `mixed-folder` | 33 of 34, 59 s, 200,000 | right, 49 s, 179,000 |
| `scans` | right, 165 s, 840,000 | 27 of 28 and one false, 140 s, 703,000 |

- In `scans` `inspect` said that a scan needs OCR and named no command. The agent drew 30 pages one by one and used Tesseract itself. Tesseract read `370` as `310` on a clean page,
  with a score of 0.87. Our own command had the same number without a mark. `inspect` names the command now. A check of digits by their shape is in work.
- In `corrected` the agent drew 11 pages with 11 commands to look at the marked values. One picture with all marked places is in work.

Three attempts at each of the eight tasks, later the same day, with the tables over many pages in the branch. Right answers, median time and
median tokens:

| Task | Common tools | With this branch |
| --- | --- | --- |
| `standby` | 3 of 3, 63 s, 170,000 | 3 of 3, 74 s, 298,000 |
| `four-labs` | 3 of 3, 30 s, 79,000 | 3 of 3, 48 s, 141,000 |
| `long-list` | 3 of 3, 105 s, 453,000 | 2 of 3, 55 s, 286,000 |
| `new-edition` | 3 of 3, 66 s, 194,000 | 3 of 3, 82 s, 271,000 |
| `corrected` | 3 of 3, 47 s, 145,000 | 3 of 3, 44 s, 227,000 |
| `big-map` | 3 of 3, 45 s, 104,000 | 3 of 3, 48 s, 166,000 |
| `mixed-folder` | 3 of 3, 37 s, 111,000 | 3 of 3, 55 s, 206,000 |
| `scans` | 2 of 3, 51 s, 138,000 | 3 of 3, 89 s, 469,000 |
| All | **23 of 24**, 1,347 s, 4,369,000 | **23 of 24**, 1,526 s, 6,743,000 |

- Both groups give the same number of right answers. With the branch the agent needs 13% more time and 54% more tokens. Before, one attempt took 58% more time.
- The branch is ahead where a table goes on over many pages: half the time in `long-list`. In its miss there the agent wrote its own reader for the
  output of `text` and took the columns of the first page for all pages. `tables` reads that list right.
- In the miss of the common tools the box for one value took in the row below it.

Done when: the scorer finds one planted mistake in each task, and the first run is recorded.

**A search for wrong answers** (2026-12-27): an agent with the task to break the library found 21 answers that were wrong or incomplete
without a note. All 21 are repaired: five about spectral maps and caption strips, four about names in a folder, five about lines through numbers and
near-white numbers, four about forms, check boxes, stamped scans and marks that a page prints itself, and three about headings and totals in tables.
Each case is a test.

Results that 0.31.0 saved must stay true. The repair of the spectral maps changed the last digits of some ratios, and `verify` then called
old folders wrong. The calculation has a version now, and old folders are checked with the earlier one.

### 2.2 Citations with numbers

A citation of a part of a Raman map stores the hash of the gray picture and the range that became black and white. It
does not store a value. A finished measurement stores its values, its calculation and hashes of its source, and
`verify` repeats it. A citation should be able to point at both.

Built on 26 December 2026. [The guide](../cite.md) has the format. A citation keeps the request or the steps, and not
a whole plan, because these are what a person can read and run.

- `openCitation` calculates the value again from the file that you pass. It believes none of the JSON, as today.
- It works for a point, for the statistics of a region, for one position of a peak ratio, and for a row of an object
  table.
- For words of a PDF, `value` holds the number as a number, next to the words as they stand there.

Done when: each field of a numeric citation is changed in a test, and opening it again says `no` or `unclear` each
time. The peak ratios agree with a separate Python calculation from the bytes of the file.

### 2.3 Ask by name

`cite` needs the value: `find: '23.4'`. That checks an answer that someone has already. For 200 reports, the question is
the other way round: what stands in the row "Fan A" under "Output power"?

- `cite(file, { row, heading })` finds the cell by its names and gives its value with a citation.
- Rows and headings match as `near` does today. Two cells that fit give `unclear` and both citations.
- A cell that is empty, crossed out or holds a dash is reported as such and never filled from a neighbor.

Done when: on the documents that were set aside, at most 1 of 100 answers is wrong without a note.

First version (2026-12-26), counted on 1,223 questions about pages that were new to it, each page template once. The
questions use the exact names, shorter names, names that the page does not have, and cells that were made empty:

| Pages | Right, exact names | Right, with a note | Unclear, with the value | Wrong without a note, all four kinds |
| --- | ---: | ---: | ---: | ---: |
| Private | 36% | 18% | 28% | 0.85% |
| Public reports | 36% | 16% | 28% | 0.40% |

Tests with made tables found two mistakes that these pages did not show. When two rows had the same name and one of the two
cells was empty, the answer was a plain `yes` for the other cell. And a limit that goes over several rows gave the number beside it.

Second round (2026-12-27), on the same pages, and on made tables that the authors of the change had not seen:

| Questions | Before | After |
| --- | --- | --- |
| Private pages: right / right with a note / wrong without a note | 36% / 18% / 0.85% | 32% / 21% / 0.49% |
| Public reports: right / right with a note / wrong without a note | 36% / 16% / 0.40% | 36% / 14% / 0.41% |
| 90 tables of web pages, 2,114 questions: wrong without a note | 43 | 8 |
| The same tables, exact names, 474 questions: right | 399 | 463 |
| 60 made test reports, 720 questions: wrong without a note | 8 | 0 |

The 8 that are left ask for a name that the table has twice, and name only one of the two places.

**The last count** (27 December 2026), on 300 files that were closed until then, with 2,637 questions, each page template once:

| | Private | Public |
| --- | ---: | ---: |
| Exact names: right | 26% | 40% |
| Exact names: right, with a note | 21% | 18% |
| Exact names: unclear, with the value in the list | 28% | 22% |
| A name that the page does not have: said so | 99.4% | 99.9% |
| **Wrong without a note, all four kinds** | **0.31%** | **0.28%** |

The goal of 1 in 100 is met. For exact names alone it is 1.0% on private pages and 0.6% on public ones. The first version of this table had
half of the private pages in the public column. The answers are the same, 7 of 2,637 are wrong without a note.

That share looks small because it counts every question. These two numbers say what can run without a person:

| | Answers without a note | Right among these |
| --- | ---: | ---: |
| A value asked by exact or shorter names, 1,277 questions | 277 (22%) | 270 (97.5%) |
| Row and headings of a value that was found, 492 values ([2.4](#24-rows-and-headings-of-real-tables)) | 119 (24%) | 102 (86%) |
| The same in 0.31.0 | 231 (47%) | 179 (77%) |

So most answers by name need a look at the picture, and names of a found value are not good enough to use unseen. Each later count gives both
numbers.

### 2.4 Rows and headings of real tables

This is the hardest part, and it serves 2.3 and the present `cite`.

- First goal: at most 1 of 100 values wrong without a note. It was 7 of 59.
- Second goal: 70 of 100 exactly right. It was 7 of 59.
- The first goal wins. A change that adds right answers and also silent mistakes is not merged.
- Posters, maps, forms, indexes in columns, and tables inside of tables caused most mistakes. Each gets a group of its
  own in the report, so that one of them can stay weak and say so.

First round, 26 December 2026. Table values with headings, each template once:

| | Open pages, 0.31.0 | Open pages, new | Set aside, 0.31.0 | Set aside, new |
| --- | --- | --- | --- | --- |
| Private: exactly right | 52% | 77% | 52% | 58% |
| Private: right with more words | 14% | 14% | 4% | 6% |
| Private: wrong without a note | 10% | 0% | 22% | 17% |
| Public: exactly right | 68% | 82% | 52% | 47% |
| Public: right with more words | 4% | 2% | 4% | 10% |
| Public: wrong without a note | 11% | 4% | 7% | 7% |

- The open pages looked solved, and the pages that were set aside are not. The new rules fit about 125 templates too
  closely. Neither goal is reached.
- The change is kept. On 176 new pages, each with a layout that no older set has, it brings exact answers from 47% to 56% and silent
  mistakes from 16% to 12% of 311 table values. It also answers slow pages in a third of the time.
- The two halves of these pages gave gains of 14 and 3 points in exact answers. Fewer than about 100 pages tell little.
- Public reports show less gain. On 122 pages of 100 new reports from USGS, NIST, NASA and NTSB, exact answers go from 40% to 42% and silent
  mistakes from 20% to 17% of 171 table values. In one half of these reports silent mistakes went up from 20% to 23%. The next round is
  judged on both kinds of pages.

Second round, 26 December 2026. A note no longer comes from a rule for each known mistake. It comes from what the page leaves open, such
as no lines around the cells or no line under the headings. About 20 rules were removed. The count is on pages that nobody had opened: 88
private pages and 62 pages of 50 public reports, 230 table values.

| | 0.31.0 | First round | Second round |
| --- | --- | --- | --- |
| Exactly right | 50% | 53% | 56% |
| Right with more words | 10% | 9% | 11% |
| Not right, with a note | 18% | 20% | 23% |
| Wrong without a note | 16% | 12% | 4% |
| Not found | 6% | 6% | 6% |

- Silent mistakes: 5% on the private pages and 1% on the public ones. The first goal is close and not reached.
- After this count one more doubt was added: words stand beside the value and are not taken for its name. It brings the private pages to 3%.
  They are no longer unseen, so only the pages that are still closed can confirm that.
- The price is notes on right answers. 53% of the right names have one, 17% had one before. On public pages it is 78%, because many of
  their tables have no lines around the cells.
- `benchmark/cite` lost exact answers, 70 to 55 of 88 on its open tables. The first round was tuned on them. On unseen pages exact answers
  rose.
- Next: fewer notes on right answers, without new silent mistakes. A table without lines needs another sign that its names are right.

**Tables over many pages** (2026-12-27). A table that goes on keeps its headings, its group and the first name of its row. The answer says from
which page they are. 400 made documents from three programs, with 2 to 6 pages, 32 designs and every value known, gave this:

| 22,432 readings with `tables` | Before | After |
| --- | --- | --- |
| Right | 11,498 | 12,376 |
| Right, with a note | 6,022 | 6,376 |
| Wrong, with a note | 4,237 | 3,544 |
| Wrong, without a note | 629 | 136 |
| Missing, without a note | 46 | 0 |

- All 136 come from one design. There the next page has a new table with the same columns and without a title or a heading. A person cannot tell it from the
  same table.
- With `cite` and 300 questions by name about later pages, 232 answers are right (86 before), 14 are wrong with a note, 54 are missing with a note, and none is
  wrong without one (12 before). 181 of 181 saved citations with a heading on an earlier page open again as the same.
- With `evidence` and `each`, one question about each document: 120 wrong rows without a note became 0, and 646 rows that were missing without a note became 0.
  A list of 54 pumps over two pages is complete now. Before, 28 rows were only counted.
- We compared 1,153 cells of real pages that had no doubt before. 1,086 are the same. Most of the others had a wrong heading and have the right one now,
  such as a battery code over a column of weights.

**The last count** (27 December 2026). 492 values in tables with headings, in 300 files that were closed until then. 0.31.0 read the same files:

| | Private, 0.31.0 | Private, now | Public, 0.31.0 | Public, now |
| --- | ---: | ---: | ---: | ---: |
| Values | 295 | 295 | 197 | 197 |
| Right | 167 | 186 | 121 | 105 |
| Right, with extra words | 18 | 23 | 12 | 23 |
| Not right, with a note | 60 | 65 | 42 | 54 |
| Wrong without a note | 39 | 11 | 13 | 6 |
| Not found | 11 | 10 | 9 | 9 |

- Wrong without a note went from 10.6 to 3.5 of 100. The first goal is 1, so it is **not met**. The second goal of 70 exactly right is not met either: it is 59.
- So the names of rows and columns stay experimental in this release, and the guide says so. The place of a value that is searched with `find` does not depend on them.
- On public reports, 16 fewer values are exactly right than before. 13 values have the second cell of the row in their name now, such as the time of an event.
- After the count we repaired what 0.31.0 had right and this version did not: a high cell beside many rows, a row of headings that comes again, and
  `n = 59` in a row that has a name. That leaves 13 of 492. These files are not unseen any more, so this is no count.
- 394 fresh filings with 12 questions each gave 225 times `yes`. We looked at every picture. 223 are right, one name lost its second line, and one ID has the extra
  spaces that the file stores.
- A repeated count of 60 made reports found that the reading over many pages had lost the names of groups in 6 of them, without a note, in 212 of 2,859 values. All
  other tests had missed it. It is repaired. **This count now belongs to the gates of each version.**

Done when: both goals hold on the documents that were set aside, counted once at the end.

### 2.5 A folder of files

One job, many files, one table.

```sh
npx purejsimage evidence reports/ --job power.json --output result/
npx purejsimage evidence result/ --check
```

- A job is JSON: the questions with their names, units and limits. An agent writes it on a few files and then runs it on
  all of them, and on the next hundred.
- `result/` holds a CSV table, one citation for each value, the small pictures, and one HTML page that opens without a
  network and shows the table next to the evidence.
- A file that fails, a value that is not there and an `unclear` answer each keep their row. The table ends with the
  counts.
- `--check` opens all citations again and lists only what changed.
- A run that was stopped goes on where it was. Memory does not grow with the number of files.
- It uses `cite` with everything that `cite` can ask: names, words, places, and the programs and measurements of blocks. It adds no
  engine. Changed pictures are the work of `compare` in part 2.7, and a job has no question for them.

Done when: the three requests at the top work from start to end, and a run over 1,000 files stays under a fixed memory
limit that is written down before it is built.

Written down on 26 December 2026, before the run over many files was built:

- **Memory limit: 512 MB** of memory in use by the whole process at its peak (peak RSS), for a run over 1,000 real files. The second half of the
  files may not raise the peak of the first half by more than 10%. One question about one file, each file in a process of its own,
  took 78 to 423 MB for 30 mixed files, with 152 MB in the middle. Node.js alone takes 72 MB of that. The largest ones are scanned books of 9
  to 23 MB and maps.
- **Time.** Three questions about one file, one after another, took 2.7 times as long as the first one alone, because each call reads the
  words of all pages again. A run opens a file once and keeps its words.
- **The import** is `purejsimage/collect`. `purejsimage/evidence` exists already and gives reports about how the library ran.

A job is JSON. It has a name for each value that a person wants, and the question for it:

```json
{
  "values": {
    "power": {
      "ask": [
        { "row": "Power at full load", "heading": "Measured" },
        { "row": "Full load", "heading": "Reading" }
      ],
      "unit": "W",
      "max": "limit"
    },
    "limit": { "row": "Power at full load", "heading": "Limit", "unit": "W" },
    "gain": { "find": "3.5 dBi", "near": "antenna gain" }
  }
}
```

| Field | Meaning |
| --- | --- |
| `row`, `heading`, `find`, `near`, `page`, `region`, `point`, `measure`, `object`, `column`, and the choice of a picture | The question, with the words of `cite` |
| `ask` | Several questions in place of one, for reports of several laboratories. The first one with a `yes` counts |
| `each` | The heading over the names of the rows, such as `"Fan"`: one line for each row below `heading`. `"row"`: the same for a table whose names have no heading. `"object"`: one line for each object in the table of the program in `measure`. `"place"` gives a line for each match or invalid place of a peak ratio. A question in `ask` can have its own |
| `unit` | The unit of the value in the table. SI prefixes are converted exactly. `"1"` is a number without a unit |
| `min`, `max` | A number in this unit, or the name of another value. They need `unit` |

Built: `purejsimage evidence FOLDER --job JOB.json --output RESULT` and `--check`, and `purejsimage/collect` for Node.js and browsers.
[The guide](../evidence.md) explains the job and the table. Counted on 27 December 2026:

| What | Result |
| --- | --- |
| Memory, 1,000 public filings, 4 questions | At most 460 MB, and the limit was 512 MB. The first 500 files reached 458 MB. Runs before the last changes reached 578 and 535 MB |
| Time of the same run | 28 minutes on a computer with other work. The slowest file took 118 seconds |
| A run that is killed | 65 kills at random moments in 9 runs. Every file of the result was the same as without a stop |
| One file opened once | 82 s in place of 176 s for 5 questions about 60 filings, with the same 300 answers |
| 12 questions about 240 filings, later that day | 632 s of processor time in place of 1,555 s, with the same answers for all but 9 of 2,880 |
| Wrong with `yes`, the 5 tasks of the test set that this part had to answer | 0 of 106 |
| Wrong with `yes`, 9 tasks of the test set | 0 of 172. It was 3 of 175 before slanted lines through a number were seen |
| Wrong with `yes`, 200 public filings with 10 questions | 3 of 66, all of them words. No number with a unit was `yes` there |
| `--check` of these 200 filings | All 384 citations open with the same answer |

**A trial with an agent, 27 December 2026.** GPT-6.1 Terra got 120 made test reports and the first request at the top: list each reading of the
standby power over its limit, 66 in all, with a small picture for each. Half of the tables have merged cells, with one name and one limit for several loads.
Two attempts in each group:

| | First | Second |
| --- | --- | --- |
| Common tools | 66 of 66 in 190 s, 186,000 tokens | It gave up and wrote no table, 139 s |
| With this version | 63 of 66 in 302 s, 818,000 tokens | 57 of 66 and 2 wrong, 95 s, 206,000 tokens |

Two attempts prove nothing about the groups, but they show how an agent works. It read the guide for the folder job and did not use the job, which
needed 13 questions for this request. It took the words of the pages with their places and wrote its own reader for tables, and that
reader failed on merged cells. The names of all cells are known to `cite`, and nothing gave them out at once. So the next
step was a function and a command that give the tables of a page as data, with the names, the place and the doubts of each value.

That is built: `readTables` from `purejsimage/cite`, and `purejsimage tables`. [The guide](../tables.md) has examples. The same agent got the
same task three more times. It used the new command in each of them and wrote no table reader of its own:

| Attempt | Readings over the limit | Reports with a gap | Time | Tokens |
| --- | --- | --- | ---: | ---: |
| Third | 66 of 66 | 8 of 8 | 63 s | 273,000 |
| Fourth | 66 of 66 | 8 of 8 | 94 s | 337,000 |
| Fifth | 66 of 66 | 8 of 8 | 44 s | 158,000 |

In the third and the fifth, three numbers had lost a zero, such as 7.7 for a printed 7.70, and the scorer calls that wrong. The CSV file of the
command wrote them so. It now keeps the printed digits.

Tables as data, counted on 27 December 2026:

| Cells | Right and sure | Right, with a note | Wrong, with a note | Wrong, without a note | Missing |
| --- | ---: | ---: | ---: | ---: | ---: |
| 360 made tables | 7,815 | 2,152 | 8 | 0 | 70 |
| 160 other made pages, 3,477 values | 1,231 | 2,158 | 74 | 10 | 4 |
| 298 labeled values of real pages | 56 | 120 | 55 | 2 | 65 |

The 10 and the 2 have three reasons, and a second round works on them: two tables with only a title between them, a heading that runs over
the line of its cell, and a bar over all columns.

The goal was at most 1 wrong of 100. The five tasks reach it, and real filings do not. What is open:

- The limit for memory is met by a small margin. Files that need more than others start from what earlier files left behind, because
  the runtime does not give all memory back. Running the files in a second process would end that. It would also help with a file that ends
  the whole process. None of the 1,000 did, but every new start would stop at the same file.
- **Request 2** works with [one command](../measurement-raman.md#find-places-above-a-limit). Add `above` or `below` to a
  peak ratio in `run --request`, `cite` or a job with `"each":"place"`. The first 16 matches and 16 invalid places
  have citations. Use `offset` and `take` for more. The spectra and the plots cover the matches on that page, and `places.csv` has
  every match and every invalid place.
  The two Raman tasks gave all three wood matches, all seven stage matches and all three gaps. NumPy agreed on
  the calculations at all 27,020 places in those maps and the full wood file, reading WDF bytes directly.
  On the 150 by 150 map, a cold Node.js process took 55 ms to read the file once in 1 MiB pieces, 612 ms to
  hash it and calculate the ratios in tiles, or 929 ms with the CSV and nine plots. Peak RSS was 153, 142 and
  180 MiB respectively. These are medians of five runs each, without saving the files.
- **Request 3** works with `purejsimage compare OLD NEW`. It has no report page and no `--check`, as the folder of a job has.
- A limit in a sentence gives `look`, and a note says when the value is outside. A limit in a footnote gives `no`. 13 values over a
  limit in the nine tasks have such limits, so `within` is empty for them.
- Most answers about real filings are `no`. With [`tables --names`](../evidence.md#find-the-names-first), a job for 200 filings went from 4 to 7 `yes`. All three new values matched the page.

### 2.6 Words of scanned pages

94 of 534 pages have no stored words. We do not write text recognition, and the core has no dependencies.

- `cite` and `text` take a function that gets the picture of a page and returns words with boxes. The application chooses
  the program or service behind it.
- Each answer from such words says so, and names the program if it was given. `found` is at most `unclear` when the
  function reports low confidence.
- Tesseract is the reference in tests. It is a program on the test machine and no dependency.

Done when: an example with Tesseract and one with a vision model work on public scans, and the import of an app that
passes no function does not grow.

Built (2026-12-26): `words` in `openPdfPages`, `cite`, `openCitation`, `findChanges` and `runCommand`, `--words tesseract` in a shell, and
[a guide](../scans.md) with both examples. A shell for agents never starts a program. Only the person who sets it up can give it a function.

- On 679 scans made from pages with known words, about 1 of 1,000 numbers that are not on the page got a `yes`.
- On 60 other scans of made test reports, 720 questions by the names of row and column: 284 of 473 values right, 7 wrong with a
  note, and one that lacked only a space without one. The rest was `unclear`. A name that the page does not have was `unclear` in 120 of 120.
- A program reads the lines of a table as `|`. That joined cells in 51 of the 60 scans, until these were left out.
- Row and headings of a value that was searched with `find` are wrong with only the general note in 4 of 100 scans. That is above
  the goal of 1.
- A digit whose shape fits another digit of the same page or file better gets a mark. On 400 made tables, wrong numbers without a mark fell from
  137 to 39, with 1 more mark on a right number of 17,861. On 300 real pages they fell from 212 to 126, with 4 more of 11,930.
- Tesseract reads the few numbers of a caption strip a second time at another size, and a difference gives a mark. On 300 made strips, wrong
  numbers without a mark fell from 2 to 0. No real microscope pictures were in this test.
- `cite` grows by 1.2 kB on its first load, also for an app that passes no function.
- Not done: the example for a vision model has never met the real service.

### 2.7 Two versions of a document

- List the values and words that changed between two PDF files, with a citation on each side.
- Moved text counts as moved, and not as removed and added.
- Pages without words fall back to `compare` with alignment.
- The same command takes two folders of pictures and says for each picture whether it is the same, another one, edited, moved or
  new. The first run of the test set showed that agents do this by eye.

Done when: 20 pairs of public documents with known changes give each change once, and an unchanged pair gives none.

Built: `purejsimage compare OLD NEW` and `findChanges` from `purejsimage/changes`. The pairs come from
[benchmark/changes](../../benchmark/changes/README.md). The last hidden set has 20 PDF pairs from four programs, 20 pairs of
folders and 202 unchanged photos. No change was called `same`, and no unchanged picture was called `edited`. The PDF pairs are made
for the test, with real photos. Pairs of public documents are still missing.

61 pairs of private filings in two editions, closed until the end, all gave an answer. An independent text reader listed the words that differ. Where the report had
room for the full text (55 pairs), it named 95% of the added words and 83% of the removed ones. Long new parts are cut after 4,000 letters, with their number of lines.

A second test, made with other photos and another program, has 169 pairs in one folder. All 73 edits were found at the right place, no
unchanged picture was called edited, and 7 answers were `unclear`.

Real reports are harder. We saved public reports again without a change, once with `pdftocairo` and once with Ghostscript. At the start, only 11 of the
first 53 copies gave no entry. The last count has 75 different reports and 150 copies. 115 copies give no entry, and 20 give only `unclear` pictures. 13 list at
least one change, and 2 do not open, because they pass a size limit. The goal of 95 of 100 is not reached.

- In 3 of the 13 the answer is right: the copy has lost stored words, up to 202 in one file. Poppler does not find them either.
- The other causes are formulas and scans whose words change with the program, dashes that Ghostscript cuts in another way, and pictures that `pdftocairo` moves or
  stores with less detail.

Catalogs are compared product by product, because their products move between pages. In the last 52 generated pairs with a code or
a name for each product, all 355 changed lines were found and no other line was listed. Two photos of removed products were
missed, and that is repaired. Products without a name are paired by their words, price and photo. When these do not fit, the answer
is `unclear`. In the public task `new-edition`, all 33 changes were found and no others.

## 3. Be there when the agent starts

One line in the notes of a project changed the use from 12 to 39 of 40 attempts. No change of the code did as much.

- [ ] Check that each integration works in its real host with 0.31.0: Pi, the AI SDK, just-bash, Claude Code, Codex,
      Copilot and Cursor.
- [ ] Later: send the texts in [`sandboxes/REQUESTS.md`](../../sandboxes/REQUESTS.md) and the skill to the directories.
      The maintainer put this aside. Only the release manager sends them.
- [ ] Say what is true: it runs where npm and native programs are not available, it shows one table row for about a tenth
      of the tokens of the page, and its answers can be checked. Do not promise more right answers.
- [ ] Run in the [isolates that agents use as sandboxes](../integration-roadmap.md#isolates-for-agents), first in Cloudflare Dynamic
      Workers. npm and native programs are missing there, so this is where the library helps most.
      The [example](../../examples/cloudflare-dynamic-worker), its [guide](../isolates.md) and a local
      [benchmark](../../benchmark/isolates) are done. Open: a run on Cloudflare, CI and a second host.
- [ ] A first real user for part 2. The maintainer has an application that works on public filings with many test
      reports. Each thing that it needs and does not find becomes a task of the test set.
- [ ] Look for use by others: public projects that import the package, and issues from people we do not know. Downloads do
      not show it. In the week of their release the new packages all had about 300 downloads each.

Issues [118](https://github.com/PureJsImage/PureJsImage/issues/118) and
[119](https://github.com/PureJsImage/PureJsImage/issues/119) hold the details.

Done when: each directory and host has a submission or a written reason against it, and one application outside of this
repository uses part 2 for its work.

## 4. Compare with other readers

For pull request 136, several thousand files were opened and their pixels compared with other readers. This found wrong
pixels that no test had seen. In a second run over 6,381 files, 147 results that failed before now work. It should not
depend on someone doing it by hand.

- A nightly run opens the files of the corpus and of a local folder, compares values with a second reader, and reports
  only what is new. Large downloads stay out of pull requests.
- The report has four groups: equal, different with a known reason, different without one, and refused.
- A case enters the corpus when it covers a new producer, version, compression or way of recording. A total number of
  cases is no goal. A folder of 100 files from one microscope counts as one.
- Goal: three different sources for each format that we call stable. 667 numerical cases cover 172 families today.
- Some files need a device that few people have. These matter most, because a reader can be written again and such a
  file cannot.

Done when: the run is on for two weeks, each difference without a reason has an issue or a fix, and the coverage page
shows which formats have fewer than three sources.

Built: [`benchmark/readers`](../../benchmark/readers/README.md) and a workflow for every night. The first run opened 7,396 files.
3,031 gave the same values, 212 differ for a known reason, and none differs without one. 711 were refused by us, 545 of them from tests
with damaged files. The others have no second reader or were refused by both. It found eight kinds of wrong values in JPEG, JPEG XL, HEIF,
WebP and TIFF, all fixed.

A second round went through the known reasons that named us as the wrong side. Scans of six microscope formats stood upside down, or
their backward scans were mirrored. A list of datasets now has all of them, and photos that are cut or damaged can be opened with a warning.
Then 5,973 files were read with the code before and after this round, to see that nothing else had changed.

What we learned about finding mistakes:

- Tests that the author of the code writes find few of the mistakes that the author did not think of. Three times, someone else
  got the finished code and the task to prove it wrong. This gave 9, then 13 defects, among them a citation of a gray picture in place of a
  damaged photo, and a value that was never written and still counted as measured.
- Each finding is a small file and one command. All of them are run again on each new version.
- Old and new version over all files of the corpus takes ten minutes, and shows changes that nobody planned.

## 5. The large experiment

After part 2 is released. Its tasks, checks and groups are fixed in writing before the first run.

- 100 to 200 new tasks from people who do not work on the library, if we find them. At least a third of them do not need
  us.
- Boxes without a network, browsers only, and boxes where everything can be installed. Python with its libraries is there
  in the last one.
- Several models of more than one vendor.
- Finding the library, finishing the task, mistakes without a warning, cost and time are reported on their own.
- The last new set was too easy: common tools solved 38 of 40. Try each task twice with common tools first, and keep a
  mix that is hard enough to show a difference in both directions.
- It never runs in CI.

200 tasks with 4 groups, 2 attempts and 3 models are 4,800 attempts. At the $0.25 of an attempt in the discovery run that
is about $1,200. Larger models cost more. Attempts with Terra cost nothing extra at present, so the first rounds use it.
The maintainer decides about the budget for other models before they start.

Done when: every attempt is published, with the tasks where the library made things worse.

## Next to this

AVIF decoding and WebP speed stay open in the [roadmap](../../ROADMAP.md#ordinary-image-priorities). Web developers are
the first users, so one of the two can go on while part 2 is built.

## Left out

- A session that stays open between shell commands. See [the measurement](#what-was-measured).
- A viewer with deep zoom for people. `openView` gives agents an overview, zoom and tiles.
- Text recognition of our own.
- Fourier transforms, more development of camera files, and GPU code, until one of the tasks needs them.
- Joining image programs and measurements into one engine.
- A search by meaning over many documents.

## Risks

| Risk | What we do |
| --- | --- |
| The code is tuned on the documents that measure it | Half of them are set aside and counted once |
| A tidy report makes a wrong value look right | Notes stand next to the value in the table, and the counts of unclear and missing values are at the top |
| A private file reaches the repository | The private set stays outside of the checkout. Only counts are written down, and a check looks for its names before a push |
| Labels of the test set are wrong | Two independent readers and a third for differences |
| `inspect` gets long and costs every agent tokens | A limit in bytes, checked by a test |
| Too many new names | One new command, `evidence`. The rest are options of `cite`, `text` and `inspect` |

## Decided on 26 December 2026

1. Everything goes into one release, with the fixes of pull request 136. The work collects on the branch `inprogress-32`.
2. The application for public filings is the first user of part 2. It runs locally with real data and is not a public
   service.
3. The texts of part 3 are put aside. Nothing is sent.
4. Agent tests can use GPT-6.1 Terra through the Codex command line. The budget for other models in part 5 is open.

Still open: the name `evidence` for the command.

## For the next cycle

The scope of this release is closed since 2026-12-27. These wait:

- More answers without a note, at the same or a better share of right ones. Today it is 22% of the questions by name.
- `each` with the heading over the row names makes more mistakes than `each: "row"`. On 60 made reports, 11 of 625 values without a note were wrong, and 1 of 741.
- `each: "row"` reads the tables of a page again for each question of a job. In long reports with several questions this takes most of the time.
- A drawn table with only one row below its headings is read as two rows without headings.
- `"each": "value"` with a heading takes all columns with its words, so "Power (W)" takes "Power limit (W)" too. A note for other names would help.
- A drafted job takes the first answer of a file. When a file has more values for a phrase, the command only says so.
- `compare`: a report page and `--check`, as folder jobs have them.
- `tables` in the browser shell and on the website.
- Read the scale bar of microscope pictures.
- Lines through numbers in a scan: gray, dashed, dotted and hand-drawn lines are mostly missed. In a file with words and drawings they are found.
- A tick that a form draws without a box leaves no trace in `text`.
- `text` over many pages: say when the headings of a table differ from the page before. An agent that parses the output itself took those of page 1 for all.
- A footnote mark beside a heading, such as "NOTE 2" at the end of its cell, can take the heading away.
- Two rows between the edges of one shade can be read as one row, when each of them lacks another value. One of 60 made reports had this in 2 of 2,859 values.
- A value that goes on in the next line of a form without lines gets only its first line.
- `compare`: a turned table with repeated headings can list a heading that did not change. Catalogs without codes are often `unclear`. JPEG 2000 pictures with a palette are skipped.

## Progress

A part is ticked when its "Done when" is met. Parts 2.1, 2.4, 2.6, 2.7 and 4 are built, and a part of their "Done when" is open.

- [x] 0: clean up
- [x] 1: the file says what you can do with it
- [ ] 2.1: the test set, and the first run with 0.31.0
- [x] 2.2: citations with numbers
- [x] 2.3: ask by name
- [ ] 2.4: rows and headings of real tables. The last count missed both goals, so the names stay experimental
- [x] 2.5: a folder of files
- [ ] 2.6: words of scanned pages. Built and measured with Tesseract. The example for a vision model has only met an answer written by hand
- [ ] 2.7: two versions of a document
- [ ] 3: be there when the agent starts
- [ ] 4: compare with other readers
- [ ] 5: the large experiment
