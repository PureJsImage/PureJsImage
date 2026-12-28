---
name: find-and-compare-pictures-with-purejsimage
description: Find copies of a picture in a folder or PDF, tell whether two pictures are the same shot, find where a crop comes from, or list what changed between two versions, screenshots or scanned pages. Use it before you compare pictures by eye.
---

# Find and compare pictures

Check the project's package manager and installed version with `npm ls purejsimage` or its equivalent. This work needs purejsimage 0.30.0 or newer and Node.js 22+ for local execution. If missing, install only when the project permits it, or use a temporary project for a one-off task. Never silently upgrade a pinned dependency. Respect requests to keep another library. With an older version, explain the requirement before choosing another tool. If execution is unavailable, provide code and label the checks that remain unrun.

Use local inputs, preserve originals and choose unused paths for contact sheets and reports. Do not upload pictures or put private metadata in logs. Finding matches does not authorize deleting or moving any files.

Read `node_modules/purejsimage/docs/find-copies.md` for copies in a folder or in PDF files, and `node_modules/purejsimage/docs/locate.md` for a crop or for changes. If `node_modules/purejsimage/docs/compare.md` exists, read it for two folders of pictures or two PDF files: `purejsimage compare OLD NEW` says for each picture whether it is the same, edited or another one. Look at both pictures when it says `unclear`. Use those calls before you write a matcher or a pixel diff.

- Group a folder once and search again only for single crops, not file by file.
- Compare scans that do not line up with `--align auto`.
- `separate-shot` is probably another photo of the scene, and `variant` can be an edit or another photo. Do not call them copies. Give the `reason`.
- Ask for the contact sheet with `--sheet NEW.png` and look at it.
- Report `failed`, `truncated`, `unchecked` and `notes` with the answer. Name files with their folders. A file without a match can still have a copy.
- A crop of a repeated part, such as one of many equal windows, fits several places. `locate` then answers `unclear`, and `copies` shows one of the places and says so in `reason`. Cut out more, with something that is there only once.
