# Add an image format

Start with a small file and the pixels you expect from an independent reader.
Use Node.js 26 and run `npm ci` in a fresh checkout. Read [the rules](../../AGENTS.md)
and [the capability checklist](../../.agents/skills/rollout-codec-capability/SKILL.md).
The tools below need a version after 0.29.0.

## Choose what the file gives you

- For a picture, implement `ImageCodec` from `src/codec.ts` in `src/codecs/`.
  See `qoi.ts`. Give the signature length, `detect`, `metadata` and `createDecoder`.
  Check sizes before allocating. Decode in rows when possible. Add an entry in
  `src/codec-entries/` and a public export in `package.json`.
- For measured samples, implement `ScientificReader` in `src/scientific/readers/`.
  See `gsf.ts`. Give a descriptor, a probe and an open function. Follow
  `scripts/render-scientific-browser-reader-catalog.ts` to include the reader.
- For a document with its own way to open, implement `FileOpener` from
  `src/inspect/formats.ts`. See `src/readers/pdf.ts`. Check the signature in
  `recognizes`. Return the document in `openFile` and put warnings in `state.note`.
  A scientific reader can do both. See `dng.ts` for a picture on `[asPicture]`,
  a named `display` and stored values when the caller chooses a dataset.

## Connect the short functions

1. Try your codec in `codecs` or reader in `readers` first. From the repo root,
   this example prints the camera preview size. Replace the import and file to try yours.

   ```sh
   node --input-type=module <<'JS'
   import { readFile } from 'node:fs/promises'
   import { createTools } from './src/tools.ts'
   import { dngReader } from './src/scientific/readers/dng.ts'
   const tools = createTools({ readers: [dngReader] })
   const file = await readFile('tests/fixtures/dng/preview.dng')
   const { width, height } = await tools.openImage(file).pixels()
   console.log(width, height) // 8 6
   JS
   ```

2. For automatic picture detection add the signature to `src/input-format.ts`.
   In `src/inspect/image-codec.ts` add one entry keyed by format. Use a dynamic
   import in `codec`, or a short `matches` check and an `opener` for a document.
   Indexed scientific readers already have loaders. `array` skips the index for
   a unique signature. Keep formats that need explicit consent out of this table.
3. Set `reader` to `fallback` for a scientific wrapper or `samples` when a reader
   must check for measured data first. In the latter case set `measuredReader` on
   the codec and implement `openPicture` on the reader. See `jp2.ts`.
   Set `worldFile` if a sidecar can place the picture on a map.
4. Put facts needed after loading on the codec under `[sourceFacts]`. Examples
   include `streamsRows`, `frameGeometry`, `normalizeDepth` and `picture`.
   Leave shared functions free of format names.

## Prove it works

- Add two small fixtures to the table in `tests/tools.test.ts`. Check independent
  pixels, regions, limits and errors in your own test. Include seeded damage cases.
- Run `npx vitest run --project fast --maxWorkers=3 tests/tools.test.ts tests/format-cost.test.ts`.
  No decoder may load at startup. A JPEG app must omit unrelated formats.
  Check the gzip budget for the first table in `browser-tests/blocks.pw.ts`.
- Follow the capability checklist for the manifest, generated files and browser tests.
  Run `npm run check` before handoff.
