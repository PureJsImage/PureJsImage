<p align="center">
  <a href="https://purejsimage.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://purejsimage.com/assets/brand/purejsimage-accent-for-dark-512.png">
      <img src="https://purejsimage.com/assets/brand/purejsimage-accent-for-light-512.png" width="280" alt="PureJsImage">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://purejsimage.com/">Website</a> ·
  <a href="https://purejsimage.com/integrations/pi/"><strong>Package guide</strong></a> ·
  <a href="https://purejsimage.com/docs/">Docs</a> ·
  <a href="https://github.com/PureJsImage/PureJsImage/tree/main/packages/pi">Source</a>
</p>

# Let Pi look at TIFF, PDF and PSD files

`@purejsimage/pi` gives the [Pi](https://pi.dev) coding agent a tool, `purejsimage_look`, that shows pictures from files that Pi cannot open by itself: TIFF, PDF pages, PSD, DICOM, GeoTIFF, FITS, microscopy stacks and [other formats](https://purejsimage.com/scientific-formats/).

## Installation

```sh
pi install npm:@purejsimage/pi
```

Use Node.js 22.19 or later. The package was tested with Pi 1.11.0. It brings PureJsImage with it and
needs no native programs, no account and no network. The model needs vision to see the pictures.

## Usage

Ask about a file in the folder where you started Pi:

```sh
pi "What is on the third page of report.pdf?"
```

The tool is in the first request to the model. We have not measured how often a model picks it by itself. If it
uses another way, name `purejsimage_look` in your question or in `AGENTS.md`.

### A TIFF with several planes

A microscope file often holds a stack: several depths (`z`) and several channels. The tool does not pick
one in silence. For the question "How many cells are in cells.tif?" the model calls the tool with
`{ "path": "cells.tif" }` and gets a sheet with seven planes and this text:

```text
cells.tif: TIFF, uint8. Axes: x 512, y 512, channel 2, z 7.
This file has several planes, and it does not say which one is meant: channel 0 to 1, z 0 to 6. If the task does not say it either, ask the person. Then call again with "plane", such as "channel=0,z=3".
The picture shows all positions along z, at channel=0. Row by row, from left to right: z=0 z=1 z=2 | z=3 z=4 z=5 | z=6. Each one has its own black and white, so do not compare how bright they are.
```

Now the model can ask you which channel you mean. After your answer it calls the tool with
`{ "path": "cells.tif", "plane": "channel=1,z=3" }` and sees that plane at full size.

### What the model can ask for

| Field | Meaning |
| --- | --- |
| `path` | The file. The only field that is required |
| `page` | A page of a PDF, from 1 |
| `find` | Words or a number in a PDF. One match gives a picture of the place. Several matches give a list with pages and places |
| `dataset` | One image of several, such as a figure of a PDF or a layer of a PSD |
| `plane` | A position in a stack, such as `z=3,channel=0` |
| `zoom` | A part to show larger, as `[x, y, width, height]` in pixels of the file |
| `range` | The values to draw as black and white, such as `[0, 4095]` |

Each answer says what the file is, what is too small to read, and how to get from a pixel of the
picture to a pixel of the file.

## When Pi's own tool is enough

Pi can read JPEG, PNG, GIF, WebP and BMP files with its `read` tool, and shrinks them to 2,000 pixels. For a
screenshot or an ordinary photo that is enough, and the description of our tool says so. For a TIFF or a PDF,
`read` returns the bytes of the file as text. Use this package for the formats that `read` does not know, and
for small details in large pictures.

Pi can also run programs with `bash`. If ImageMagick or Poppler is installed, it can convert a file
itself. It then has to choose the page, the plane and the size without a hint.

## Folders and safety

The tool reads files and writes nothing. It opens files below the folder where Pi runs. A link that
leads out of the folder does not open. The folder must not be writable for people that you do not trust,
because they could swap a link while a file opens. To add folders, start Pi with this option. Separate
several folders with `:`, or with `;` on Windows.

```sh
pi --purejsimage-folder /data/scans "Which of the files in /data/scans show a fracture?"
```

This limit is for our tool only. Pi's `read` and `bash` can open other files.

A picture or a PDF can contain text that tries to give orders to the model. The tool passes on what is
in the file, so treat files from strangers with care.

## Limits and cost

| | |
| --- | --- |
| Tool description | about 400 tokens in each request (1,601 bytes with the lines in the system prompt) |
| Text of an answer | under 4 kB |
| Picture of an answer | one, at most 1,568 pixels on the long side and about 1,568 tokens |
| Time | 30 seconds for a call. Pressing Esc stops it |
| Input | 256 MB for ordinary pictures, 268 million pixels |

A photo with 24 million pixels takes 2 to 4 seconds. A page of a PDF usually takes less than a second.
Pi keeps the last picture open for a minute, so a zoom into the same photo takes about 0.1 seconds. That
can hold more than 100 MB of memory for a large photo.

By default, `find` reads the text that is stored in a PDF. A scan without stored text has to be looked at page by
page. The answer names these pages. Words from text recognition can be wrong, and the answer says so.

In your own Pi extension, call the default export as `purejsimage(pi, { words: readScan })`.
Only the extension chooses the [reader](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scans.md)
that `find` uses for scans. Add `hiddenWords: 'replace'` to read pages with invisible text again.
These options need a version of PureJsImage after 0.31.0.

## Compatibility

| Package | Versions |
| --- | --- |
| Pi | tested with 1.11.0 on Node.js |
| PureJsImage | 0.30.0 or newer, below 1.0 |
| Node.js | 22.19 or later |

The standalone Pi program, which runs on Bun, was not tested.

To use the same tool in your own app, see [@purejsimage/ai-sdk](https://purejsimage.com/integrations/ai-sdk/).
