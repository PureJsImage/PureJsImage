---
name: find-and-compare-pictures-with-purejsimage
description: Find copies of a picture in a folder or PDF, tell whether two pictures are the same shot, find where a crop comes from, or list what changed between two versions, screenshots or scanned pages. Use it before you compare pictures by eye.
---

# Find and compare pictures

Run `npm ls purejsimage`. This work needs 0.30.0. With an older version, say so before you choose another tool.

Read `node_modules/purejsimage/docs/find-copies.md` for copies in a folder or in PDF files, and `docs/locate.md` for a crop or for changes. Use those calls before you write a matcher or a pixel diff.

- Group a folder once and search again only for single crops, not file by file.
- Compare scans that do not line up with `--align auto`.
- `separate-shot` is probably another photo of the scene, and `variant` can be an edit or another photo. Do not call them copies. Give the `reason`.
- Ask for the contact sheet with `--sheet NEW.png` and look at it.
- Report `failed`, `truncated`, `unchecked` and `notes` with the answer. Name files with their folders. A file without a match can still have a copy.
- A crop of a repeated part, such as one of many equal windows, fits several places. `locate` then answers `unclear`, and `copies` shows one of the places and says so in `reason`. Cut out more, with something that is there only once.
