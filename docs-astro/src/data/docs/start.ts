import type { Method, Parameter } from './types.ts'

const input: Parameter = {
  name: 'input',
  type: 'string | Uint8Array | Blob | URL | ImageSource',
  description:
    'The image. Node.js also takes a path. A browser takes a `File`, `Blob`, `Uint8Array` or `URL`.',
}
const signal: Parameter = {
  name: 'options.signal',
  type: 'AbortSignal',
  default: 'undefined',
  description: 'Cancel the work with an AbortController.',
}
const galaxy = 'Save https://purejsimage.com/assets/readme/hubble-galaxy.jpg as `galaxy.jpg`.'
const heights =
  'Save the height map https://purejsimage.com/demo-data/scientific/hela/hela-z.gsf beside the script.'
const packageGuide = (name: string) =>
  `https://github.com/PureJsImage/PureJsImage/blob/main/docs/${name}.md`

/** The functions that choose the codec or reader by themselves. */
export const start: readonly Method[] = [
  {
    id: 'inspect',
    name: 'inspect',
    runtime: 'Node.js',
    signature: 'inspect(input: ImageInput | URL, options?: InspectionOptions): Promise<Inspection>',
    summary:
      'Say what a file is and what it holds. Reads the headers of photos and of scientific, medical and map files.',
    parameters: [
      input,
      {
        name: 'options.name',
        type: 'string',
        default: 'the name of the file',
        description: 'A file name for bytes that have none. Some formats depend on it.',
      },
      {
        name: 'options.companions',
        type: 'readonly File[]',
        default: '[]',
        description:
          'The other files of a format with several, such as `.hdr` and `.img`. In Node.js, files beside a path are found without it.',
      },
      {
        name: 'options.reader',
        type: 'string',
        default: 'undefined',
        description: 'Use this reader, such as `gsf`, when the file fits several.',
      },
      signal,
    ],
    returns:
      'A promise for an object with `status`, `format` and `datasets`. Each dataset has `width`, `height`, `sampleType`, `axes`, `components` with units, and `operations` that you can call on it.',
    example: `import { inspect } from 'purejsimage'

const { status, format, datasets } = await inspect('photo.jpg')
console.log(status, format, datasets[0].width, datasets[0].height)`,
    expected: 'Prints `open JPEG 1400 864`.',
    pitfall:
      'A damaged or unknown file does not throw. Check that `status` is `open`, and read `message` when it is not. A path that does not exist throws.',
    memory: 'Reads headers and metadata, and decodes no pixels.',
    related: ['preview', 'convert', 'open-image'],
    source: 'src/inspect/node.ts',
    guide: { href: '/docs/image-inspector/', label: 'Inspect files in code or from a shell' },
  },
  {
    id: 'convert',
    name: 'convert',
    runtime: 'Node.js',
    signature:
      'convert(input: ImageInput | URL, recipe: Recipe, options?: ConvertOptions): Promise<Converted>',
    summary:
      'Resize, shrink or change the format of any image in one call. Finds the codec by itself.',
    parameters: [
      input,
      {
        name: 'recipe.format',
        type: "'jpeg' | 'png' | 'webp' | 'avif' | 'gif' | 'tiff' | 'cog' | 'npy' | 'ome-tiff' | 'ome-zarr'",
        description: 'The output format. Set this or `accept`.',
      },
      {
        name: 'recipe.accept',
        type: 'readonly string[]',
        default: 'undefined',
        description:
          'The formats that the receiver takes. `convert` picks one from the pixels, and returns a file that already fits unchanged.',
      },
      {
        name: 'recipe.width, recipe.height',
        type: 'number',
        default: 'the size of the source',
        description: 'The largest size. The shape stays the same and nothing is enlarged.',
      },
      {
        name: 'recipe.fit',
        type: "'inside' | 'cover' | 'contain' | 'fill'",
        default: 'inside',
        description: 'How to fill the box when both sides are set. `cover` cuts the edges.',
      },
      {
        name: 'recipe.quality',
        type: 'number',
        default: '80 for JPEG and WebP, 72 for AVIF',
        description: 'From 1 to 100.',
      },
      {
        name: 'recipe.maxBytes',
        type: 'number',
        default: 'undefined',
        description: 'The largest file size. Lowers the quality first, then the size.',
      },
      {
        name: 'options.limits',
        type: 'object',
        default: 'the library limits',
        description: 'Refuse large files, such as `{ maxPixels: 40_000_000 }`.',
      },
      {
        name: 'options.sink',
        type: 'ImageSink',
        default: 'undefined',
        description: 'Write the file there and return no `bytes`.',
      },
      signal,
    ],
    returns:
      'A promise for an object with `bytes`, `mimeType`, `width`, `height`, `size`, the full `recipe`, and `changes` that lists what the output no longer holds.',
    example: `import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage'

const small = await convert('photo.jpg', { format: 'webp', width: 480, maxBytes: 20_000 })
await writeFile('small.webp', small.bytes)
console.log(small.mimeType, small.width, small.height, small.size <= 20_000)`,
    expected: 'Writes small.webp and prints `image/webp 480 296 true`.',
    pitfall:
      'EXIF, XMP and the color profile are not copied. To keep them, use `createImageLibrary()` with `keepExif()`.',
    memory:
      'Photos are decoded and resized in rows where the format allows it. The finished file is in memory unless you pass `sink`.',
    related: ['convert-many', 'inspect', 'resize'],
    source: 'src/convert/node.ts',
    guide: { href: packageGuide('convert'), label: 'Every option of a recipe' },
  },
  {
    id: 'convert-many',
    name: 'convertMany',
    runtime: 'Node.js',
    signature:
      'convertMany(input: ImageInput | URL, recipes: Record<string, Recipe>, options?: ConvertOptions): Promise<Record<string, Converted>>',
    summary: 'Make several files from one image, such as a thumbnail and a large copy.',
    parameters: [
      input,
      {
        name: 'recipes',
        type: 'Record<string, Recipe>',
        description: 'A name for each output and its recipe. See `convert()`.',
      },
      signal,
    ],
    returns: 'A promise for an object with the same names. Each value is a result of `convert()`.',
    example: `import { writeFile } from 'node:fs/promises'
import { convertMany } from 'purejsimage'

const { large, square } = await convertMany('photo.jpg', {
  large: { format: 'webp', width: 1024 },
  square: { format: 'jpeg', width: 200, height: 200, fit: 'cover' },
})
await writeFile('large.webp', large.bytes)
await writeFile('square.jpg', square.bytes)
console.log(large.height, square.height)`,
    expected: 'Writes both files and prints `632 200`.',
    pitfall: 'One recipe that cannot be made fails the call, and you get none of the files.',
    memory:
      'The photo is decoded once, or twice when a PNG keeps more than 8 bits. The finished files are in memory.',
    related: ['convert', 'encode-to-size'],
    source: 'src/convert/node.ts',
    guide: { href: packageGuide('convert'), label: 'Every option of a recipe' },
  },
  {
    id: 'open-image',
    name: 'openImage',
    runtime: 'Node.js',
    signature: 'openImage(input: ImageInput | URL, options?: OpenOptions): Opening',
    summary:
      'Find, count, measure and draw objects. Add steps to the image and ask for a table, a picture or pixels.',
    parameters: [
      input,
      {
        name: 'options.dataset, options.at, options.channel, options.region',
        type: 'number | object',
        default: 'the only image of the file',
        description:
          'Choose an image, a plane such as `{ z: 3 }`, a channel or a part of the file. The error lists the choices when a file holds several.',
      },
      {
        name: 'options.limits',
        type: 'object',
        default: '512 MiB for maxWorkingBytes',
        description: 'Limits for the file and for the memory of the steps.',
      },
      signal,
    ],
    returns:
      'A chain of steps. End it with `table()`, `file()`, `pixels()`, `look()` or `results()`, which return promises.',
    example: `import { writeFile } from 'node:fs/promises'
import { openImage } from 'purejsimage'

const spots = openImage('galaxy.jpg')
  .blur({ sigma: 1 })
  .threshold({ above: 200 })
  .objects()
  .keep({ area: { min: 20 } })

const [table, picture] = await Promise.all([spots.table(), spots.outline().file()])
console.log(table.rowCount, table.row(0).area)
await writeFile('spots.png', picture.bytes)`,
    expected: `${galaxy} The code prints \`2 396\` and writes the photo with both objects outlined.`,
    pitfall:
      'Two separate `await` calls read the file twice. Ask for the results together with `Promise.all()`.',
    memory: 'Works in tiles, up to `limits.maxWorkingBytes`. `explain()` tells the memory first.',
    related: ['run', 'run-many', 'inspect'],
    source: 'src/blocks/open-node.ts',
    guide: { href: '/docs/blocks/', label: 'Every step with an example' },
  },
  {
    id: 'run',
    name: 'run',
    runtime: 'Node.js',
    signature: 'run(input: ImageInput | URL, program: Program, options?: RunOptions): Opening',
    summary: 'Run a saved chain of steps on a file. The program is JSON.',
    parameters: [
      input,
      {
        name: 'program',
        type: 'Program',
        description:
          'What `JSON.stringify()` gives for a chain. It is checked before the file is opened.',
      },
      {
        name: 'options.inputs',
        type: 'Record<string, ImageInput | URL>',
        default: '{}',
        description: 'The other files that the program names.',
      },
      signal,
    ],
    returns:
      'A chain, like `openImage()`. End it with `table()`, `file()`, `look()` or `results()`.',
    example: `import { openImage, run } from 'purejsimage'

const spots = openImage('galaxy.jpg').threshold({ above: 200 }).objects()
const saved = JSON.stringify(spots)

const table = await run('galaxy.jpg', JSON.parse(saved)).table()
console.log(table.rowCount)`,
    expected: `${galaxy} The code prints \`111\`, because no step removes the small spots.`,
    pitfall: 'File names and limits are not saved. Pass them again.',
    memory: 'The same as for `openImage()`.',
    related: ['open-image', 'run-many'],
    source: 'src/blocks/open-node.ts',
    guide: { href: packageGuide('blocks'), label: 'Save a chain and run it again' },
  },
  {
    id: 'run-many',
    name: 'runMany',
    runtime: 'Node.js',
    signature:
      'runMany(input: string | Iterable<ImageInput>, program: Program | Chain, options?: ManyOptions): Promise<ManyTable>',
    summary: 'Run the same steps on many files and get one table.',
    parameters: [
      {
        name: 'input',
        type: 'string | Iterable<ImageInput>',
        description: 'A folder, a list of files or the `File` objects of a page.',
      },
      {
        name: 'program',
        type: 'Program | Chain',
        description: 'A chain from `openImage()` or a saved program.',
      },
      signal,
    ],
    returns:
      'A promise for a table with the file in the first column. `failed` lists the files that did not work, each with `file`, `code` and `message`.',
    example: `import { writeFile } from 'node:fs/promises'
import { openImage, runMany } from 'purejsimage'

const spots = openImage('galaxy.jpg')
  .blur({ sigma: 1 })
  .threshold({ above: 200 })
  .objects()
  .keep({ area: { min: 20 } })

const all = await runMany(['galaxy.jpg', 'missing.jpg'], spots)
await writeFile('spots.csv', all.toCSV())
console.log(all.rowCount, all.failed.length)`,
    expected: `${galaxy} The code prints \`2 1\`. The second file does not exist and is listed in \`failed\`.`,
    pitfall: 'A bad file does not stop the run. Check `failed` before you use the table.',
    memory: 'One file at a time. The table of all files stays in memory.',
    related: ['open-image', 'run'],
    source: 'src/blocks/open-node.ts',
    guide: { href: packageGuide('blocks'), label: 'Measure many files' },
  },
  {
    id: 'locate',
    name: 'locate',
    runtime: 'Node.js',
    unreleased: true,
    signature: 'locate(part: ImageInput | URL, options: LocateOptions): Promise<LocateResult>',
    summary:
      'Find a picture inside another one, also when it was resized, turned, mirrored or saved again.',
    parameters: [
      {
        name: 'part',
        type: 'string | Uint8Array | Blob | URL | ImageSource',
        description: 'The crop or copy to look for.',
      },
      {
        name: 'options.in',
        type: 'string | Uint8Array | Blob | URL | ImageSource',
        description: 'The picture to search.',
      },
      {
        name: 'options.part, options.whole',
        type: 'SelectionOptions',
        default: 'the only image of each file',
        description:
          'Choose a page, figure, plane, channel or region on each side, such as `{ page: 2 }`.',
      },
    ],
    returns:
      'A promise for `answer` (`yes`, `no` or `unclear`) and `reason`. Only `yes` gives `kind`, `corners`, `scale`, `turn`, `share` and the methods `toWhole(x, y)` and `toPart(x, y)`.',
    example: `import { writeFile } from 'node:fs/promises'
import { locate, openImage } from 'purejsimage'

const region = { x: 200, y: 100, width: 240, height: 200 }
const crop = await openImage('galaxy.jpg', { region }).file({ format: 'png' })
await writeFile('crop.png', crop.bytes)

const found = await locate('crop.png', { in: 'galaxy.jpg' })
if (found.answer === 'yes') {
  const { x, y } = found.toWhole(0, 0)
  console.log(found.answer, found.kind, Math.round(x), Math.round(y))
} else {
  console.log(found.answer, found.reason)
}`,
    expected: `${galaxy} The code prints \`yes copy 200 100\`, the top left corner of the crop.`,
    pitfall:
      'Read `kind` on a `yes`. A `shared` region or a `variant` is not a copy. Very small crops, repeated patterns and smooth pictures can give `unclear`.',
    memory: 'Compares views of up to 800 pixels a side.',
    related: ['find-copies', 'open-view', 'open-image'],
    source: 'src/locate/input.ts',
    guide: { href: packageGuide('locate'), label: 'Read the position and compare after alignment' },
  },
  {
    id: 'find-copies',
    name: 'findCopies',
    runtime: 'Node.js',
    unreleased: true,
    signature:
      'findCopies(input: string | Iterable<ImageInput>, options?: CopyOptions): Promise<CopyReport>',
    summary:
      'Group the copies in a folder, or find where one picture is used. Looks inside PDF, PSD and TIFF files too.',
    parameters: [
      {
        name: 'input',
        type: 'string | Iterable<ImageInput>',
        description:
          'A folder, or a list of paths, bytes, `File` objects or picture addresses. A folder gives absolute paths. A list keeps relative paths, so open them from the same working directory.',
      },
      {
        name: 'options.of',
        type: 'ImageInput',
        default: 'undefined',
        description: 'Look for this picture only. The answer is in `places`.',
      },
      {
        name: 'options.index',
        type: 'string',
        default: 'undefined',
        description:
          'Reuse results for unchanged files. A search can reopen candidates to check their pixels.',
      },
      {
        name: 'options.maxChecks',
        type: 'number',
        default: 'stops after several misses',
        description: 'Check up to this many candidates of `of`, from 1 to 1024.',
      },
      {
        name: 'options.maxEntriesPerFile',
        type: 'number',
        default: '256',
        description: 'How many pictures to read from one file, from 1 to 1024.',
      },
      signal,
    ],
    returns:
      'A promise for an object with `groups`, `links`, `places`, `files`, `failed` and `notes`. Each place has the `picture`, its `kind` and the `box` in pixels.',
    example: `import { writeFile } from 'node:fs/promises'
import { convert, findCopies } from 'purejsimage'

const small = await convert('galaxy.jpg', { format: 'webp', width: 400 })
await writeFile('small.webp', small.bytes)

const report = await findCopies(['galaxy.jpg', 'photo.jpg', 'small.webp'])
console.log(report.failed, report.notes)
for (const group of report.groups) console.log(group.files)

const { places, failed, notes } = await findCopies(['galaxy.jpg', 'photo.jpg'], { of: 'small.webp' })
console.log(failed, notes)
for (const place of places) console.log(place.picture, place.box)`,
    expected: `${galaxy} Use any other picture as \`photo.jpg\`. The code prints the names of the two copies, then \`galaxy.jpg\` with a box that covers all of it.`,
    pitfall:
      'Read `notes` and `failed` before you treat the list as complete. They tell you how many candidates were skipped and which files could not be read.',
    memory:
      'Keeps a small description of each picture, not its pixels. A folder of 1,000 photos took 644 MiB in our test.',
    related: ['locate', 'open-view', 'scan-directory'],
    source: 'src/copies/node.ts',
    guide: {
      href: packageGuide('find-copies'),
      label: 'Search PDFs, zoom into a figure, read the links',
    },
  },
  {
    id: 'open-view',
    name: 'openView',
    runtime: 'Node.js',
    unreleased: true,
    signature:
      'openView(input: ImageInput | URL | PictureAddress, options?: OpenViewOptions): Promise<OpenView>',
    summary:
      'Show a large image to a vision model. Gives an overview, says what is too small to read in it, and zooms.',
    parameters: [
      { ...input, type: 'ImageInput | URL | PictureAddress' },
      {
        name: 'options.for',
        type: 'string',
        default: 'claude',
        description: 'The model that gets the pictures. It decides their size.',
      },
      {
        name: 'options.maxEdge, options.maxTokens',
        type: 'number',
        default: 'the limits of the model',
        description: 'Your own limits for each picture.',
      },
      {
        name: 'options.dataset, options.page, options.at, options.channel',
        type: 'number | string | object',
        default: 'the default picture or a request to choose one',
        description: 'Choose an image, a page of a PDF, a plane or a channel.',
      },
      signal,
    ],
    returns:
      'A promise for a view with `overview`, `zoom(region)`, `tiles()` and `close()`. Each picture has `bytes`, `mimeType`, `tokens`, `shows`, `hidden` and `toFile(x, y)`.',
    example: `import { writeFile } from 'node:fs/promises'
import { openView } from 'purejsimage'

const view = await openView('galaxy.jpg', { maxEdge: 480 })
await writeFile('overview.jpg', view.overview.bytes)

const part = await view.zoom({ x: 280, y: 130, width: 160, height: 140 })
await writeFile(part.mimeType === 'image/png' ? 'part.png' : 'part.jpg', part.bytes)
const { x, y } = part.toFile(100, 50)
console.log(x, y)
await view.close()`,
    expected: `${galaxy} The code writes two pictures and prints \`313 146\`, the pixel of the file under (100, 50) of the second one.`,
    pitfall:
      'A position that a model reads from a picture counts pixels of that picture. Convert it with `toFile()`.',
    memory:
      "Check `view.notes` for repeated reads if smaller copies exceed the memory limit. In code only, `store: 'disk'` can use temporary storage until `close()`. Allow up to 4/3 of the decoded image size on disk. Reads can be slower and cached pages can still count as memory.",
    related: ['find-copies', 'preview', 'open-image'],
    source: 'src/view/open-view.ts',
    guide: {
      href: packageGuide('view'),
      label: 'Sizes for each model, tiles and the shell command',
    },
  },
  {
    id: 'preview',
    name: 'preview',
    runtime: 'Node.js',
    signature: 'preview(input: ImageInput | URL, options?: PreviewOptions): Promise<PreviewResult>',
    summary: 'Make a small PNG of any file, also of measured values that have no colors.',
    parameters: [
      input,
      {
        name: 'options.width, options.height',
        type: 'number',
        default: '512',
        description: 'The picture fits inside this box. It is never enlarged.',
      },
      {
        name: 'options.palette',
        type: "'grayscale' | 'viridis' | 'magma' | 'inferno' | 'plasma'",
        default: 'grayscale',
        description: 'Colors for measured values.',
      },
      {
        name: 'options.at, options.channel, options.region',
        type: 'object | number',
        default: 'the first plane',
        description: 'Choose a plane, a channel or a part.',
      },
      signal,
    ],
    returns:
      'A promise for an object with `bytes`, `mimeType`, `width`, `height`, the `selection` that was shown and the `display` range.',
    example: `import { writeFile } from 'node:fs/promises'
import { preview } from 'purejsimage/inspect'

const { bytes, width, height } = await preview('hela-z.gsf', { width: 150, palette: 'magma' })
await writeFile('cell.png', bytes)
console.log(width, height)`,
    expected: `${heights} The code writes cell.png and prints \`150 150\`.`,
    pitfall: 'A preview has display colors. Use `readPoint()` or `extract()` for the numbers.',
    memory: 'Reads a smaller stored level when the file has one.',
    related: ['read-point', 'extract', 'inspect'],
    source: 'src/inspect/node.ts',
    guide: { href: '/docs/image-inspector/', label: 'Previews and values' },
  },
  {
    id: 'read-point',
    name: 'readPoint',
    runtime: 'Node.js',
    signature: 'readPoint(input: ImageInput | URL, options: PointOptions): Promise<PointResult>',
    summary: 'Read the original number at one pixel, with its unit and position.',
    parameters: [
      input,
      {
        name: 'options.x, options.y',
        type: 'number',
        description: 'Column and row, counted from 0.',
      },
      {
        name: 'options.dataset, options.at, options.channel',
        type: 'number | object',
        default: 'the only image of the file',
        description: 'Choose an image, a plane or a channel.',
      },
      signal,
    ],
    returns:
      'A promise for an object with `value`, `unit`, `sampleType`, `position` and `valid`, which is `false` for a missing sample.',
    example: `import { readPoint } from 'purejsimage/inspect'

const { value, unit } = await readPoint('hela-z.gsf', { x: 144, y: 81 })
console.log(value.toExponential(3), unit)`,
    expected: `${heights} The code prints \`1.366e-6 m\`.`,
    pitfall: 'Each call opens the file. For many points, use `openInspection()` once.',
    memory: 'Reads the tile or row that holds the pixel, when the format allows it.',
    related: ['extract', 'preview', 'read-scientific-value'],
    source: 'src/inspect/node.ts',
    guide: { href: '/docs/image-inspector/', label: 'Previews and values' },
  },
  {
    id: 'extract',
    name: 'extract',
    runtime: 'Node.js',
    signature:
      'extract(input: ImageInput | URL, options?: SelectionOptions): Promise<ExtractResult>',
    summary: 'Save a region of the original numbers as a NumPy file.',
    parameters: [
      input,
      {
        name: 'options.region',
        type: '{ x, y, width, height }',
        default: 'the whole plane',
        description: 'The part to read, in pixels.',
      },
      {
        name: 'options.dataset, options.at, options.channel',
        type: 'number | object',
        default: 'the only image of the file',
        description: 'Choose an image, a plane or a channel.',
      },
      signal,
    ],
    returns:
      'A promise for an object with `npy`, the bytes of a NumPy file, and `sidecar`, JSON text with units, positions and the source.',
    example: `import { writeFile } from 'node:fs/promises'
import { extract } from 'purejsimage/inspect'

const region = { x: 143, y: 81, width: 3, height: 2 }
const { npy, sampleType, unit } = await extract('hela-z.gsf', { region })
await writeFile('heights.npy', npy)
console.log(sampleType, unit)`,
    expected: `${heights} The code writes heights.npy, which \`numpy.load()\` opens as 2 rows of 3, and prints \`float32 m\`.`,
    pitfall: 'NumPy files hold no units or positions. Save `sidecar` too when you need them.',
    memory: 'The region is in memory once.',
    related: ['read-point', 'preview', 'convert'],
    source: 'src/inspect/node.ts',
    guide: { href: '/docs/image-inspector/', label: 'Previews and values' },
  },
  {
    id: 'scan-directory',
    name: 'scanDirectory',
    runtime: 'Node.js',
    signature: 'scanDirectory(path: string, options?: ScanOptions): Promise<Inventory>',
    summary: 'List what is in a folder. Files that belong together are one entry.',
    parameters: [
      {
        name: 'path',
        type: 'string',
        description: 'The folder. In a browser, pass a list of `File` objects to `scan()`.',
      },
      {
        name: 'options.limits',
        type: 'object',
        default: 'the library limits',
        description: 'Limits for each file.',
      },
      signal,
    ],
    returns:
      'A promise for `summary` with the counts, `entries` with `primary`, `format`, `status` and `datasets`, and `skipped` files.',
    example: `import { mkdir, copyFile } from 'node:fs/promises'
import { scanDirectory } from 'purejsimage/inspect'

await mkdir('pictures')
await copyFile('photo.jpg', 'pictures/photo.jpg')
const { summary, entries } = await scanDirectory('pictures')
console.log(summary.files, entries[0].primary, entries[0].format)`,
    expected: 'Prints `1 photo.jpg JPEG`.',
    pitfall:
      'One call takes at most 8,192 files. For larger folders use `scanToFile()`, which can also continue after a stop.',
    memory: 'Reads headers. The list stays in memory.',
    related: ['inspect', 'run-many'],
    source: 'src/inspect/directory.ts',
    guide: { href: '/docs/image-inspector/', label: 'Scan a folder' },
  },
]
