import { readFile, writeFile } from 'node:fs/promises'
import geoManifest from '../capabilities/geo-manifest.json' with { type: 'json' }
import manifestJson from '../capabilities/manifest.json' with { type: 'json' }
import { describeBlocks } from '../src/blocks/index.ts'
import type { ChangeOptions } from '../src/changes/types.ts'
import type { ConvertOptions, ConvertRecipe } from '../src/convert/index.ts'
import type { CopyOptions } from '../src/copies/types.ts'
import type { SizeTargetOptions } from '../src/encode-to-size.ts'
import type { PointOptions, SelectionOptions } from '../src/inspect/index.ts'
import type { PreviewOptions } from '../src/inspect/preview.ts'
import type { InspectionOptions } from '../src/inspect/types.ts'
import type {
  AvifEncodeOptions,
  CompositeOptions,
  CropOptions,
  GifEncodeOptions,
  JpegEncodeOptions,
  ModulateOptions,
  PngEncodeOptions,
  ResizeOptions,
  RotateOptions,
  SharpenOptions,
  TiffEncodeOptions,
  WebpEncodeOptions,
} from '../src/pipeline.ts'
import type { OpenViewOptions } from '../src/view/open-view.ts'
import { parseCapabilityManifest } from './capability-manifest.ts'

const path = 'docs/index.md'

// The type checks each option name against the library.
const options = <T>(...names: (T extends unknown ? keyof T & string : never)[]) => names.join(' ')

const blocks = describeBlocks().map(({ name, purpose, parameters }) => {
  const names = Object.keys(parameters.properties).join(' ')
  const sentence = purpose.split(/\. (?=[A-Z])/u)[0]?.replace(/\.$/u, '')
  return `- ${name}(${names}): ${sentence}.`
})

const inspectCalls = [
  `- inspect(${options<InspectionOptions>('reader', 'dataset', 'page', 'companions', 'name', 'limits', 'signal')}): Say what a file is.`,
  `- preview(${options<PreviewOptions>('width', 'height', 'format', 'quality', 'region', 'range', 'palette', 'contactSheet')}): PNG or JPEG for viewing.`,
  `- readPoint(${options<PointOptions>('x', 'y')}): One original value with its unit.`,
  `- extract(${options<SelectionOptions>('region')}): Original values as a NumPy file.`,
  `- All but inspect also take ${options<SelectionOptions>('dataset', 'axes', 'at', 'channel', 'frame', 'level')} to pick a plane.`,
  '- scan(files), scanDirectory(path), openInspection(file): Many files, or many reads of one.',
]

const convertCalls = [
  `- convert(file, recipe): New size, format or byte limit. Recipe: ${options<ConvertRecipe>('version', 'format', 'accept', 'width', 'height', 'fit', 'maxPixels', 'region', 'dataset', 'page', 'axes', 'at', 'kind', 'stored', 'tolerantDecoding', 'channel', 'frame', 'component', 'range', 'palette', 'background', 'quality', 'lossless', 'maxBytes', 'maxBase64Bytes', 'choose')}. Third argument: ${options<ConvertOptions>('limits', 'signal', 'codecs')} sink.`,
  '- convertMany(file, recipes): Several files from one decode.',
  '- explainConvert(file, recipe): Size, losses and memory without decoding.',
]

const imageCalls = [
  '- autoOrient(): Apply the EXIF rotation.',
  `- resize(${options<ResizeOptions>('width', 'height', 'fit', 'position', 'kernel', 'background', 'withoutEnlargement')}): Change the size.`,
  `- crop(${options<CropOptions>('x', 'y', 'width', 'height')}): Keep a rectangle.`,
  `- rotate(degrees, ${options<RotateOptions>('background')}), flip(), flop(): Turn or mirror.`,
  `- blur(${options<SharpenOptions>('sigma')}), sharpen(${options<SharpenOptions>('sigma', 'amount', 'threshold')}): Filter.`,
  `- grayscale(), modulate(${options<ModulateOptions>('brightness', 'saturation', 'hue', 'lightness')}): Change colors.`,
  `- composite(image, ${options<CompositeOptions>('left', 'top', 'gravity', 'blend', 'opacity')}): Add a watermark.`,
  '- keepExif(), keepIcc(), keepXmp(): Copy metadata, which is dropped otherwise.',
  `- jpeg(${options<JpegEncodeOptions>('quality', 'optimize', 'progressive', 'background', 'chromaSubsampling')})`,
  `- webp(${options<WebpEncodeOptions>('quality', 'lossless', 'nearLossless', 'effort', 'lowMemory')})`,
  `- png(${options<PngEncodeOptions>('compressionLevel', 'optimize', 'palette', 'quantize')})`,
  `- avif(${options<AvifEncodeOptions>('quality', 'effort', 'lossless', 'bitDepth', 'chromaSubsampling')})`,
  `- tiff(${options<TiffEncodeOptions>('compression', 'layout', 'format')}), gif(${options<GifEncodeOptions>('dither', 'loop')})`,
  '- toFile(path), toUint8Array(), toBuffer(), toBlob(), toSink(sink), toRaw(): Write the result.',
  '- metadata(): Size, format, orientation and color of the input.',
  `- encodeToSize(image, ${options<SizeTargetOptions>('maxBytes', 'minQuality', 'fallbackWidth')}): Fit a byte limit. purejsimage/encode-to-size.`,
  '- variants(image, sizes): Several sizes from one decode. purejsimage/variants.',
]

const manifest = parseCapabilityManifest(manifestJson)
const codecs = manifest.codecs.flatMap(({ id, name, experimental, packageFormat, write }) => {
  if (packageFormat === undefined) return []
  const uses = write.status === 'unsupported' ? 'read' : 'read write'
  if (id === 'heif')
    return [
      `- experimental/heic: ${uses}. ${name}. Opt-in only. The MIT license grants no patent rights for HEVC.`,
    ]
  const separate = experimental ? '. Not in `allCodecs`' : ''
  return [`- ${id}: ${uses}${name.toLowerCase() === id ? '' : `. ${name}`}${separate}`]
})

const codecIds = new Set(
  manifest.codecs.flatMap(({ id, packageFormat }) => (packageFormat === undefined ? [] : [id])),
)
const formatLine = (entry: string, name: string, extensions: readonly string[] = []) => {
  const id = entry.split('/').at(-1) ?? entry
  const known = `${id} ${name}`.toLowerCase()
  const more = extensions.filter((extension) => !known.includes(extension.toLowerCase()))
  const details = [
    ...(name.toLowerCase() === id ? [] : [name]),
    ...more.map((extension) => `.${extension}`),
  ]
  return `- ${[id, details.join(' ')].filter(Boolean).join(': ')}`
}
const scientific = manifest.scientificReaders
  .filter(({ packageExport }) => !codecIds.has(packageExport.split('/').at(-1) ?? ''))
  .map(({ packageExport, format, extensions }) => formatLine(packageExport, format, extensions))
const geographic = geoManifest.formats
  .filter(({ id }) => id !== 'cog')
  .map(({ publicEntry, name }) => formatLine(publicEntry, name))

const text = `<!-- Generated by scripts/render-docs-index.ts. Do not edit. -->
# Index of blocks, options and formats

One line each, for searching: \`grep -i svs node_modules/purejsimage/docs/index.md\`

## Blocks

Chained after \`openImage(file)\` from \`purejsimage\`. See [blocks.md](blocks.md) and
[block-reference.md](block-reference.md).

${blocks.join('\n')}
- table(), file(), pixels(), look(), results(): Results. explain(), toJSON(): The plan and the program.
- folderSink(path), zarrStore(view): OME-Zarr in a folder, or calculated chunk by chunk. purejsimage/blocks.

## Inspect

From \`purejsimage/inspect\`. See [inspect.md](inspect.md).

${inspectCalls.join('\n')}

## Look closely

From \`purejsimage\`, for a model that looks at pictures. See [view.md](view.md).

- openView(file, ${options<OpenViewOptions>('for', 'maxEdge', 'maxTokens', 'range', 'component', 'background', 'store')}): An overview that a model gets without further shrinking. Also takes dataset axes at channel frame.
- overview, hidden: The picture, and what cannot be seen in it.
- zoom(x y width height): A part at full size. tiles(maxTiles): All parts.
- toFile(x, y), fromFile(x, y): From a pixel of a picture to pixels of the file, and back.

## Find and compare

From \`purejsimage\`. See [compare](compare.md), [copies](find-copies.md), [locate](locate.md).

- To [draw PDF pages](pdf-pages.md), import \`openPdfPages\` from \`purejsimage/pdf-pages\`. Pass \`await paper.draw(3)\` to convert or openView. Read word boxes with \`await paper.text(3)\`. Check notes.
- cite(file, find near region point measure maxTokens): Find a value in a PDF, or cite a measured number. Gives its row and headings as a small picture and a [citation](cite.md) in JSON. openCitation(citation, { file }) checks the place again. From \`purejsimage/cite\`.
- For PDFs only, import the same functions and types from \`purejsimage/cite/pdf\`. Either entry can reopen the saved citation.
- readTables(file, { page row heading }): Every table of a PDF as data. Each value has the names of its row and column, its place and its doubts. From \`purejsimage/cite\`. See [tables](tables.md).
- collectFolder(folder, output, job): Ask many files the same questions and write a table with a picture and a citation for each value. See [evidence](evidence.md). \`collect(files, job)\` works without a disk. From \`purejsimage/collect\`.
- locate(part, in part whole sheet): Where one picture lies in another: corners, scale, turn, share. Answers yes, no or unclear.
- findCopies(folder or files, of index ${options<CopyOptions>('sheet', 'maxChecks', 'maxEntriesPerFile', 'onProgress', 'signal')}): Groups of copies in photos, PDF pages and figures, PSD layers and TIFF pages. With \`of\`, every place of one picture. Nothing found counts only when truncated and failed are empty and unchecked is 0.
- findChanges(old, new, ${options<ChangeOptions>('sheet', 'pictures', 'signal')}): Changes in folders, PDFs or pictures. From \`purejsimage/changes\`.
- openImage(a).compare(with align tolerance): Where two images differ. \`align: 'auto'\` for a resize or turn.
- { file, page }, { file, dataset }, { file, at }: The address of a picture in a file. All functions use it.

## Convert

From \`purejsimage\`. See [convert.md](convert.md).

${convertCalls.join('\n')}

For an app that must be one file, \`createTools({ codecs, readers })\` from \`purejsimage/tools\` gives
\`openImage\`, \`run\` and \`convert\` with only the formats that you pass. \`createInspect\`, \`createConvert\`,
\`createLocate\`, \`createFindCopies\` and \`createOpenView\` make one function each.

Other steps, chained after \`createImageLibrary(codecs).open(file)\`:

${imageCalls.join('\n')}

## Image formats

Codecs in \`purejsimage/codecs/NAME\`.

${codecs.join('\n')}

## Scientific formats

\`inspect\`, \`preview\`, \`extract\` and \`openImage\` find the reader. Direct use: \`purejsimage/scientific/readers/NAME\`.

${scientific.join('\n')}

## Geographic formats

\`purejsimage/geo/readers/NAME\`

${geographic.join('\n')}
`

if (process.argv.includes('--check')) {
  if ((await readFile(path, 'utf8').catch(() => '')) !== text)
    throw new Error(`${path} is stale. Run npm run capabilities:generate`)
} else await writeFile(path, text)
