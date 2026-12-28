import { globSync, readFileSync } from 'node:fs'
import { build, type Plugin } from 'esbuild'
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
// It loads a decompressor with `await import()` in a host that has none.
const portable = 'compression/portable.ts'
const starts = {
  'src/index.ts': [],
  'src/browser.ts': [portable],
  'src/blocks/index.ts': [],
  'src/convert/index.ts': [...light, portable],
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

// Count a format in a string, a space-separated list, a reader ID, a table key or a
// regular expression such as /\.(?:png|tiff?)$/iu. OME-TIFF is a different format.
function countNames(text: string, name: string) {
  const literal = new RegExp(
    `['"\x60](?:purejsimage/(?:codecs/)?|(?:[a-z0-9-]+ )*)${name}(?=['"\x60]| [a-z0-9-])`,
    'gu',
  )
  const alternative = new RegExp(`(?:[|^]|\\(\\?:|\\\\\\.)${name}\\??(?=[|)$])`, 'gu')
  const key = new RegExp(`^ +${name}: ['"]`, 'gmu')
  return [literal, alternative, key].reduce((n, re) => n + (text.match(re)?.length ?? 0), 0)
}

it('counts identifiers in lists, expressions and reader names', () => {
  expect(
    countNames("'tiff jp2 psd'.split(' ') /^(?:jp2|tiff?)$/iu 'purejsimage/codecs/jp2'", 'jp2'),
  ).toBe(3)
  expect(countNames("['tiff'] /\\.(?:png|tiff?)$/iu", 'tiff')).toBe(2)
})

it('names formats in shared code no more often than before', () => {
  const names = ['dicom', 'dng', 'exr', 'heif', 'jp2', 'jpegxl', 'pdf', 'psd', 'tiff'] as const
  const files = globSync('src/{blocks,convert,copies,inspect,locate,view}/**/*.ts')
  const text = files
    .filter((file) => !file.includes('.generated.') && file !== 'src/inspect/image-codec.ts')
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n')
  const found = names.map((name) => [name, countNames(text, name)])
  // A new format says what is special about it in its codec or reader, so that shared code stays
  // the same. When you remove a name, lower its number. No number goes up.
  expect(Object.fromEntries(found)).toEqual({
    dicom: 0,
    dng: 1,
    exr: 0,
    heif: 1,
    jp2: 0,
    jpegxl: 0,
    pdf: 0,
    psd: 0,
    tiff: 3,
  })
})

/** Leaves out what loads on use, since that part can need the codec itself. */
const startOnly: Plugin = {
  name: 'start-only',
  setup(build) {
    build.onResolve({ filter: /^\./ }, ({ kind }) =>
      kind === 'dynamic-import' ? { external: true } : undefined,
    )
  },
}

it('leaves a codec out of an app that uses only another function of its module', async () => {
  const uses = {
    detectAvif: ['avif', 'avif'],
    hasMergedAlpha: ['psd', 'vnd.adobe.photoshop'],
    inspectJpegXlStructure: ['jpegxl', 'jxl'],
    openTiffDocument: ['tiff', 'tiff'],
  }
  for (const [name, [file, type]] of Object.entries(uses)) {
    const text = async (names: string) => {
      const { outputFiles } = await build({
        stdin: {
          contents: `export { ${names} } from './src/codecs/${file}.ts'`,
          resolveDir: process.cwd(),
        },
        bundle: true,
        minify: true,
        write: false,
        format: 'esm',
        plugins: [startOnly],
      })
      return outputFiles[0]?.text ?? ''
    }
    expect(await text(`${file}Codec`)).toContain(`image/${type}`)
    expect(await text(name), name).not.toContain(`image/${type}`)
  }
})

it('reads TIFF tags without bundling pixel decoders for instrument files', async () => {
  const { metafile } = await build({
    entryPoints: ['lext', 'eer', 'scanimage', 'jpk'].map(
      (name) => `src/scientific/readers/${name}.ts`,
    ),
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    outdir: 'unused',
  })
  for (const file of Object.values(metafile.outputs)) {
    const used = Object.keys(file.inputs)
    expect(used).toContain('src/codecs/tiff-read.ts')
    expect(
      used.filter((path) => /\/(?:jpeg-baseline|jpeg2000-packets|tiff-lerc)\.ts$/u.test(path)),
    ).toEqual([])
  }
})
