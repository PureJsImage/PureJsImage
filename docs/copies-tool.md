# Find copies

## Quick Answer

Drop a folder on [Find copies](https://purejsimage.com/copies/) or choose several files.
The page groups pictures that match, even after a crop, a turn or a JPEG save.
The index stays in this tab. No files are uploaded. Close it or choose another collection to clear the index.

Choose **Try seven files**. Five pictures belong to one group. The two satellite views
share a strip of land, so they appear separately. **Most pixels** tells you about size.
A larger picture can have less detail. Two pictures can be linked through a third.
Check the originals when small changes matter.

Drop a picture on the second field to find where it appears. Try **Find the sample crop**.
Look for the box on the galaxy and in figure 0 of the PDF. **Zoom** shows the match at
full size. Large matches open in parts. **Compare** opens both pictures in What changed.
A new question reuses the index and can reopen a few files to verify a match.

Check the notes and unreadable files before using the result. **Check more** continues
with a higher limit when the search skips candidates. A tiny crop can be missed.
Try a larger crop with more detail. Separate shots can look alike even at full size.

The page accepts up to 8,192 files. It reads up to 4,096 pictures in each file, including
PDF scans and figures, PSD layers and TIFF pages. The byte count is for the whole file.
Save JSON for the full report or CSV for rows of files, links, places and notes.

## Run it in Node.js

This needs version 0.30.0 or newer. Save the [galaxy](https://purejsimage.com/assets/readme/hubble-galaxy.jpg)
and [paper](https://purejsimage.com/demo-data/app/copies/paper.pdf) in a folder named
`photos`. Save [crop.jpg](https://purejsimage.com/demo-data/app/copies/crop.jpg) beside
the folder. Run `npx purejsimage copies photos --of crop.jpg` or save this as
`find.mjs` and run `node find.mjs`. Expect a match in both files.

```js
import { findCopies } from 'purejsimage'

const result = await findCopies('photos', { of: 'crop.jpg' })
console.log(result.places, result.truncated, result.failed, result.unchecked)
```

The command reads up to 4,096 pictures per file. Add `--max-entries` to read more. Leave out `--of crop.jpg` to see groups.
