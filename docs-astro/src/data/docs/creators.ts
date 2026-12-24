import type { Method, Parameter } from './types.ts'

const formats: readonly Parameter[] = [
  {
    name: 'formats.codecs',
    type: 'readonly ImageCodec[]',
    default: '[]',
    description:
      'Codecs for pictures, such as `jpegCodec` from `purejsimage/codecs/jpeg`. They read pictures and write them.',
  },
  {
    name: 'formats.readers',
    type: 'readonly FileReader[]',
    default: '[]',
    description:
      'Readers for scientific files and maps, such as `gsfReader` from `purejsimage/scientific/readers/gsf`. A reader goes before the codecs.',
  },
]
const photo = `const photo = await (await fetch('/photo.jpg')).blob()`
const samples =
  'Serve https://purejsimage.com/assets/readme/hubble-galaxy.jpg at /galaxy.jpg and https://purejsimage.com/demo-data/app/copies/crop.jpg at /crop.jpg.'
const inputs =
  'It works on a `File`, `Blob`, bytes or a URL. A path fails with `INVALID_INPUT`, also in Node.js.'
const guide = {
  href: 'https://github.com/PureJsImage/PureJsImage/blob/main/docs/browser-support.md#choose-one-function',
  label: 'Compare the size of each function, with one format and with all',
}
const size = (minified: number, gzip: number) =>
  `With only \`jpegCodec\` the script is ${minified} KB, or ${gzip} KB with gzip.`

/** Functions that make one of the short functions with chosen formats, for an app in one file. */
export const creators: readonly Method[] = [
  {
    id: 'create-tools',
    name: 'createTools',
    runtime: 'Browser',
    signature: 'createTools(formats?: ToolsOptions): { openImage, run, convert }',
    summary:
      'Make `openImage`, `run` and `convert` with only the formats you pass, for an app in one file.',
    parameters: formats,
    returns:
      'An object with `openImage`, `run` and `convert`. They take the same options and give the same results as the functions from `purejsimage`.',
    example: `import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { createTools } from 'purejsimage/tools'

const { openImage, convert } = createTools({ codecs: [jpegCodec] })
${photo}
const { width, height } = await convert(photo, { format: 'jpeg', width: 480 })
const bright = await openImage(photo).threshold({ above: 200 }).objects().table()
console.log(width, height, bright.rowCount)`,
    expected: 'Prints `480 296 2670`: the size of the smaller JPEG and the number of bright areas.',
    pitfall: `Pass the codec of the output too. \`file()\` writes a PNG and needs \`pngCodec\`. ${inputs}`,
    memory:
      'The same as the functions from `purejsimage`. The script holds every step. When you need only one task, the other functions on this list are smaller.',
    related: ['open-image', 'run', 'convert'],
    source: 'src/tools.ts',
    guide,
  },
  {
    id: 'create-convert',
    name: 'createConvert',
    runtime: 'Browser',
    unreleased: true,
    signature: 'createConvert(formats?: ToolsOptions): typeof convert',
    summary: 'Make `convert` with only the formats you pass, for an app in one file.',
    parameters: formats,
    returns: 'The function `convert(input, recipe, options)` with the same recipes and results.',
    example: `import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { createConvert } from 'purejsimage/tools'

const convert = createConvert({ codecs: [jpegCodec] })
${photo}
const small = await convert(photo, { format: 'jpeg', width: 480, maxBytes: 50_000 })
console.log(small.mimeType, small.width, small.height, small.size <= 50_000)`,
    expected: 'Prints `image/jpeg 480 296 true`.',
    pitfall: `Pass a codec for each format that you write, also for every format in \`accept\`. Without one, the call says which codec is missing. ${inputs}`,
    memory: `${size(686, 260)} It takes recipes. For steps such as \`threshold\` use \`createTools()\`.`,
    related: ['convert', 'create-tools', 'create-inspect'],
    source: 'src/tools/convert.ts',
    guide,
  },
  {
    id: 'create-inspect',
    name: 'createInspect',
    runtime: 'Browser',
    unreleased: true,
    signature: 'createInspect(formats?: ToolsOptions): typeof inspect',
    summary: 'Make `inspect` with only the formats you pass, for an app in one file.',
    parameters: formats,
    returns:
      'The function `inspect(input, options)` with the same results. The result names no next command.',
    example: `import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { createInspect } from 'purejsimage/tools'

const inspect = createInspect({ codecs: [jpegCodec] })
${photo}
const { status, format, datasets } = await inspect(photo)
console.log(status, format, datasets[0].width, datasets[0].height)`,
    expected: 'Prints `open JPEG 1400 864`.',
    pitfall: `A file of another format is no error. It gives \`status: 'unsupported'\`, its format when known, and a \`message\`. Check \`status\` before you read \`datasets\`. ${inputs}`,
    memory: `${size(239, 87)} This is the smallest of these functions.`,
    related: ['inspect', 'create-convert', 'create-open-view'],
    source: 'src/tools/inspect.ts',
    guide,
  },
  {
    id: 'create-locate',
    name: 'createLocate',
    runtime: 'Browser',
    unreleased: true,
    signature: 'createLocate(formats?: ToolsOptions): typeof locate',
    summary: 'Make `locate` with only the formats you pass, for an app in one file.',
    parameters: formats,
    returns: 'The function `locate(part, { in })` with the same options and results.',
    example: `import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { createLocate } from 'purejsimage/tools'

const locate = createLocate({ codecs: [jpegCodec] })
const [crop, galaxy] = await Promise.all(
  ['/crop.jpg', '/galaxy.jpg'].map(async (path) => (await fetch(path)).blob()),
)
const place = await locate(crop, { in: galaxy })
if (place.answer !== 'yes') throw new Error(place.reason)
const { x, y } = place.toWhole(0, 0)
console.log(place.kind, Math.round(x), Math.round(y))`,
    expected: `${samples} It prints \`copy 148 90\`.`,
    pitfall: `Both pictures need a codec or a reader. A file without one is an error with the code \`UNSUPPORTED_FORMAT\`. ${inputs}`,
    memory: size(449, 166),
    related: ['locate', 'create-find-copies', 'create-open-view'],
    source: 'src/tools/locate.ts',
    guide,
  },
  {
    id: 'create-open-view',
    name: 'createOpenView',
    runtime: 'Browser',
    unreleased: true,
    signature: 'createOpenView(formats?: ToolsOptions): typeof openView',
    summary: 'Make `openView` with only the formats you pass, for an app in one file.',
    parameters: formats,
    returns: 'The function `openView(input, options)` with the same options and results.',
    example: `import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { createOpenView } from 'purejsimage/tools'

const openView = createOpenView({ codecs: [jpegCodec] })
${photo}
const view = await openView(photo, { maxEdge: 480 })
const part = await view.zoom({ x: 300, y: 200, width: 400, height: 300 })
const { x, y } = part.toFile(0, 0)
console.log(view.overview.width, part.width, x, y)
await view.close()`,
    expected: 'Prints `480 400 300 200`.',
    pitfall: `Pass a reader or codec for the input only. The view brings its own PNG and JPEG encoder. ${inputs}`,
    memory: `${size(569, 211)} The smaller copies of the picture stay in memory unless you set \`store: 'disk'\`.`,
    related: ['open-view', 'create-locate', 'create-find-copies'],
    source: 'src/tools/view.ts',
    guide,
  },
  {
    id: 'create-find-copies',
    name: 'createFindCopies',
    runtime: 'Browser',
    unreleased: true,
    signature: 'createFindCopies(formats?: ToolsOptions): typeof findCopies',
    summary: 'Make `findCopies` with only the formats you pass, for an app in one file.',
    parameters: formats,
    returns:
      'The function `findCopies(files, options)` with the same results. Its report also has `index`, which you can pass to the next call.',
    example: `import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { createFindCopies } from 'purejsimage/tools'

const findCopies = createFindCopies({ codecs: [jpegCodec] })
const files = await Promise.all(
  ['galaxy.jpg', 'crop.jpg'].map(async (name) => {
    const response = await fetch(\`/\${name}\`)
    return new File([await response.blob()], name)
  }),
)
const { links, failed } = await findCopies(files)
for (const { from, to, kind } of links) console.log(from, kind, to)
console.log(failed.length)`,
    expected: `${samples} It prints \`crop.jpg inside galaxy.jpg\` and \`0\`.`,
    pitfall:
      'A file without a codec or reader stops nothing. It goes to `failed`, so check that list. Pass a list of `File` objects, bytes or `{ name, input }` pairs. The name of a folder fails, also in Node.js. For PDFs, pass `pdfReader` from `purejsimage/readers/pdf` in `readers`.',
    memory: `${size(498, 187)} It reads one picture at a time. Large JPEGs are read at a smaller size.`,
    related: ['find-copies', 'create-locate', 'create-open-view'],
    source: 'src/tools/copies.ts',
    guide,
  },
]
