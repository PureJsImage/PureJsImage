---
name: extract-pictures-from-pdf-with-purejsimage
description: Save figures and scanned pages of a PDF as image files, draw whole pages, and read the words that a PDF stores, with their places. A scan without stored words needs an OCR tool.
---

# Pages, words and pictures of a PDF

Check the project's package manager and installed version with `npm ls purejsimage` or its equivalent. These commands need purejsimage 0.30.0 or newer and Node.js 22+. Use the installed package. If it is missing, add it only when the project permits it, or use a temporary project for a one-off task. Never silently upgrade a pinned dependency. With an older version, explain the requirement before choosing another tool. If execution is unavailable, provide code and label the checks that remain unrun.

Use local inputs and keep the originals intact. Choose unused output paths before extraction or rendering. Do not upload documents or put private metadata in logs. The commands below run from the project root after confirming the local CLI is installed. Pick by what the user wants:

| Wanted | Command |
| --- | --- |
| A figure or photo from a page | `./node_modules/.bin/purejsimage inspect FILE.pdf` lists them with their pages, eight at a time. `./node_modules/.bin/purejsimage convert FILE.pdf figure.png --dataset 0` saves the first one with its own pixels and transparency. |
| A whole page as a file | `./node_modules/.bin/purejsimage convert FILE.pdf page.png --page 3 --width 1600` draws its text and drawings too. A scanned page keeps its stored size when that is smaller. |
| How a page looks | `./node_modules/.bin/purejsimage view FILE.pdf --page 3`, then look at the picture it names. |
| Words, such as an order number | `./node_modules/.bin/purejsimage text FILE.pdf --page 3 --json` lists the words of one page, each with its box. |

A label and its value can be in different `lines`. The same `y` means the same row. The boxes count in the `width` and `height` of that answer, and `view --zoom X,Y,WIDTH,HEIGHT` takes them.

`text` reads stored words only. If `lines` is empty, the page is a scan, is blank or has its letters as drawings. Look at it with `view`. For a scan, say that it stores no words, and use an OCR tool that the project has. If you read the words from the picture yourself, say that too.

Before you quote a number, read `notes`, or `report` after `convert`. They name replaced fonts, skipped parts and words that text recognition stored in a scan. `node_modules/purejsimage/docs/pdf-pages.md` covers pages and words, and `node_modules/purejsimage/docs/convert.md` has the options for saving. Reopen generated files, check their dimensions and selected page or figure, and report output paths, warnings and failures. Distinguish executed results from proposed code.
