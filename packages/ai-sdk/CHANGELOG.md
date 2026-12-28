# @purejsimage/ai-sdk changelog

## Unreleased

## 0.2.0 - 2026-12-27

- Let the app set `words` and `hiddenWords` to search scanned PDFs. This needs PureJsImage 0.32.0 or newer.

## 0.1.0 - 2026-12-25

- Add `imageTools({ files })` for files in memory, in Node.js, browsers and edge functions.
- Add `imageTools({ folder })` in `@purejsimage/ai-sdk/node` for a folder on disk.
- The tool `purejsimage_look` shows one picture from a PDF, TIFF, PSD, DICOM or other image file, finds
  words in a PDF, and returns the picture as a part of the tool result.
- Add an example app that answers a question about a PDF and shows the place.
