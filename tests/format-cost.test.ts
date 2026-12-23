import { globSync, readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

/** Small files that only recognize a format or read its header. */
const light = [
  'codecs/crc32.ts',
  'codecs/jpeg-marker-walk.ts',
  'codecs/jpegxl-errors.ts',
  'codecs/jpegxl-exif.ts',
  'codecs/tiff-signature.ts',
  'scientific/formats/jp2-colors.ts',
]
const starts = {
  'src/index.ts': [],
  'src/browser.ts': [],
  'src/blocks/index.ts': [],
  'src/convert/index.ts': light,
  'src/inspect/index.ts': light,
  'src/locate/input.ts': light,
  'src/copies/browser.ts': light,
}

it('starts every short function without the code of a format', async () => {
  const { metafile } = await build({
    entryPoints: Object.keys(starts),
    bundle: true,
    splitting: true,
    write: false,
    metafile: true,
    platform: 'node',
    format: 'esm',
    outdir: 'unused',
    logLevel: 'error',
  })
  for (const [start, allowed] of Object.entries(starts)) {
    const files = new Set([start])
    for (const file of files)
      for (const { kind, path } of metafile.inputs[file]?.imports ?? [])
        if (kind === 'import-statement') files.add(path)
    const formats = [...files]
      .map((file) => file.replace('src/', ''))
      .filter((file) =>
        /^(?:codecs|codec-entries|readers|compression|scientific\/(?:formats|readers))\//u.test(
          file,
        ),
      )
    // Load the file with `await import()` where it is used, or move the shared part out of it.
    expect(
      formats.filter((file) => !allowed.some((known) => known === file)),
      `${start} loads the code of a format at its start`,
    ).toEqual([])
  }
})

it('names formats in shared code no more often than before', () => {
  const names = ['dicom', 'dng', 'exr', 'heif', 'jp2', 'jpegxl', 'pdf', 'psd', 'tiff'] as const
  const files = globSync('src/{blocks,convert,copies,inspect,locate,view}/**/*.ts')
  const text = files
    .filter((file) => !file.includes('.generated.'))
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n')
  const found = names.map((name) => [
    name,
    text.match(RegExp(`'(?:purejsimage/)?${name}'`, 'gu'))?.length ?? 0,
  ])
  // A new format says what is special about it in its codec or reader, so that shared code stays
  // the same. When you remove a name, lower its number. No number goes up.
  expect(Object.fromEntries(found)).toEqual({
    dicom: 1,
    dng: 11,
    exr: 11,
    heif: 3,
    jp2: 9,
    jpegxl: 14,
    pdf: 1,
    psd: 5,
    tiff: 22,
  })
})
