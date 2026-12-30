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

const uploadGuide = { href: '/guides/uploads/', label: 'Handle uploads and read the change codes' }
const memoryGuide = { href: '/guides/image-memory/', label: 'Plan memory for one or more files' }
const pictureInput: Parameter = {
  name: 'input',
  type: 'ConvertInput',
  description:
    'A path in Node.js, bytes, File, Blob, URL, ImageSource, chain, baseline JPEG stream or WebP stream. A browser cannot open a local path. For ConvertPixels, pass ImageData or rasterizeSvg output. Supply width, height and data (Uint8Array or Uint8ClampedArray). The format is rgba8. Optional stride counts bytes per row. Set alpha to straight (default) or premultiplied. Only srgb colorSpace works. For Display P3 request sRGB from getImageData. Leave the pixels unchanged until the call ends. Pixels have no managed bound.',
}
const memoryOptions: Parameter[] = [
  {
    name: 'options.maxManagedBytes',
    type: 'number',
    default: 'off',
    description:
      'Maximum managed bytes for this job. An unknown bound gives UNSUPPORTED_OPERATION. An excess gives LIMIT_EXCEEDED. Still JPEG, PNG and WebP resizes can include accept, borders, describe, verify, basic tags and profile preservation. For a refusal, read details.alternatives for each change, sameOutput and optional requiredBytes.',
  },
  {
    name: 'options.memoryBudget',
    type: 'MemoryBudget',
    default: 'off',
    description: 'Share reservations across calls. The smaller of the two limits applies.',
  },
]
const streamLength: Parameter = {
  name: 'options.inputBytes',
  type: 'number',
  default: 'undefined',
  description:
    'Exact length of a ReadableStream<Uint8Array>. Use one baseline JPEG pass or a buffered WebP. Use a fresh stream after planning.',
}
const uploadOptions: Parameter[] = [
  {
    name: 'options.describe',
    type: 'boolean',
    default: 'false',
    description:
      'Describe the upload and list losses with each change. A JPEG stream can omit tables outside the header.',
  },
  {
    name: 'options.verify',
    type: 'boolean',
    default: 'false',
    description:
      'Reopen each collected result and decode it. Cannot use a sink. A failed check throws VERIFICATION_FAILED with details.check, details.expected and details.actual.',
  },
  {
    name: 'options.codecs',
    type: 'readonly ImageCodec[]',
    default: '[]',
    description:
      'Try these codecs before the built-in readers. HEIC requires explicit registration.',
  },
  {
    name: 'options.name',
    type: 'string',
    default: 'file name if available',
    description:
      'Supply the original name for bytes. With describe, compare its extension and the declared Blob type with the header.',
  },
  {
    name: 'options.limits',
    type: 'InspectionLimits',
    default: 'library limits',
    description:
      'Limit input bytes, pixels and decoded storage with maxInputBytes, maxPixels and maxDecodedBytes.',
  },
  ...memoryOptions,
  signal,
]
const sourceFields: NonNullable<Method['fields']> = [
  {
    name: 'source',
    type: 'SourceDescription | undefined',
    description:
      'With describe, read format, mimeType, bytes, upright width and height, stored size, orientation, kind, frames, pages, hasAlpha, bitDepth and color (model, profile, hdr). Check parts, metadata kinds and unchecked facts. Compare declared.nameMatches and declared.mimeTypeMatches with the supplied name and mimeType. A chain may have no single source.',
  },
  {
    name: 'source.pictures',
    type: 'readonly SourcePicture[]',
    description:
      'Main picture first. Each entry has a role and may have width, height, a byte range with exclusive end, dataset or frame. Read morePictures for the count beyond the first 64. Roles are main, gain-map, depth, alpha, preview, second-view, layer and other.',
  },
  {
    name: 'changes',
    type: 'readonly Change[]',
    description:
      'Read code (ChangeCode) and message. With describe, loss is none, size, pixels, color, alpha, time, pictures or metadata. The optional fields from and to hold a ChangeValue (string, number or flat object with string, number or boolean values). Look at because for the requested field. A plan marks pixel-dependent changes with possible: true.',
  },
  {
    name: 'recipe',
    type: 'ConvertRecipe',
    description:
      'The settings used, including the chosen format and actual color policy. Save these to repeat a conversion.',
  },
]
const resultFields: NonNullable<Method['fields']> = [
  ...sourceFields,
  {
    name: 'checks',
    type: 'readonly ConversionCheck[] | undefined',
    description:
      'With verify, each check reports name, expected, actual and ok. Checks cover the decoded file and its settings. The metadata check tests the policy. It can pass with no fields under basic. Compare required credits separately.',
  },
]
const planFields: NonNullable<Method['fields']> = [
  {
    name: 'managedMemory',
    type: 'ManagedMemory',
    description:
      'For status fits or over, compare requiredBytes with maxBytes. For unknown, read reason. The destination is collect or sink. The partial count is countedBytes. Each ManagedMemoryBuffer in buffers gives kind, bytes and outputs for this destination.',
  },
  {
    name: 'strategy',
    type: 'ConvertStrategy',
    description:
      'Read passes for outputs, scaleDenominators, retained buffers and purpose. The repeat field is none, quality or quality-and-size. Read reason for the choice.',
  },
]
const recipes: Parameter = {
  name: 'recipes',
  type: 'Record<string, ConvertRecipe>',
  description:
    'Name each output. Each recipe takes the same fields as convert, including metadata and color.',
}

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
      'A damaged or unknown file does not throw. Check that `status` is `open`, and read `message` when it is not. For rejected uploads, `details.input` can identify the file kind. A path that does not exist throws.',
    memory: 'Reads headers and metadata, and decodes no pixels.',
    related: ['preview', 'convert', 'open-image'],
    source: 'src/inspect/node.ts',
    guide: { href: '/docs/image-inspector/', label: 'Inspect files in code or from a shell' },
  },
  {
    id: 'convert',
    name: 'convert',
    runtime: 'Node.js',
    unreleased: true,
    signature:
      'convert(input: ConvertInput, recipe: ConvertRecipe, options?: ConvertOptions): Promise<ConvertResult | ConvertFacts>',
    summary: 'Resize or change format. The upload options need a version after 0.33.0.',
    parameters: [
      pictureInput,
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
          'Several formats keep only the first frame. For animated chat use WebP with maxBytes. A fitting file can come back unchanged if the metadata and color policies allow it.',
      },
      {
        name: 'recipe.width, recipe.height',
        type: 'number',
        default: 'the size of the source',
        description:
          'Maximum dimensions by default. A byte target can shrink them. Read the returned width and height. For an exact canvas use both dimensions and contain.',
      },
      {
        name: 'recipe.fit',
        type: "'inside' | 'cover' | 'contain' | 'fill'",
        default: 'inside',
        description: 'How to fill the box when both sides are set. `cover` cuts the edges.',
      },
      {
        name: 'recipe.background',
        type: 'string',
        default: 'white for JPEG and borders, black for missing samples',
        description:
          'Use `#ffffff` for white. Fills transparent parts in every frame, `contain` borders and missing samples. PNG, WebP, GIF and AVIF keep transparency by default. Filling it in these formats needs version 0.30.0 or newer.',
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
        name: 'recipe.metadata',
        type: "'none' | 'basic'",
        default: 'strip on encode',
        description:
          'none removes private tags even with accept. basic writes available capture time, camera make and model, creator, credit and copyright. Credits can identify people. Omit basic for GIF.',
      },
      {
        name: 'recipe.color',
        type: "'srgb' | 'keep'",
        default: 'sRGB on encode',
        description:
          'With accept, request srgb explicitly to convert a different profile. keep retains a checked RGB profile when possible. Check recipe.color and COLOR_CONVERTED for a fallback. Omit keep for GIF.',
      },
      ...uploadOptions,
      streamLength,
      {
        name: 'options.sink',
        type: 'ImageSink',
        default: 'undefined',
        description: 'Write the file there and return no `bytes`.',
      },
    ],
    fields: resultFields,
    returns:
      'ConvertResult includes bytes, mimeType, width, height, size, unchanged, exact and report. With a sink you get ConvertFacts without bytes or checks.',
    example: `import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage/convert'

const small = await convert('photo.jpg', {
  format: 'webp', width: 480, maxBytes: 20_000, metadata: 'none', color: 'srgb'
}, { describe: true, verify: true }).catch(error => {
  const d = error.details
  if (d?.input) console.error('Detected', d.input)
  if (d?.suggested) console.error(d.suggested, d.rows, d.height)
  if (error.code === 'VERIFICATION_FAILED') {
    const { check, expected, actual } = error.details
    console.error(check, expected, actual)
  }
  throw error
})
console.log(small.source.format, small.checks.every(check => check.ok))
await writeFile('small.webp', small.bytes)
console.log(small.mimeType, small.width, small.height, small.size <= 20_000)`,
    expected: 'Writes small.webp and prints `jpeg true` and `image/webp 480 296 true`.',
    pitfall:
      'On rejection, details.input can be empty, text, html, svg, archive, compound, audio, video, media or unknown. A container says nothing about its contents. For damaged JPEGs, details.suggested can offer tolerantDecoding: "partial". Check rows against height before deciding whether to retry.',
    memory:
      'Photos are decoded and resized in rows where the format allows it. The finished file is in memory unless you pass `sink`.',
    related: ['convert-many', 'explain-convert', 'memory-budget', 'inspect', 'resize'],
    source: 'src/convert/node.ts',
    guide: uploadGuide,
  },
  {
    id: 'convert-many',
    name: 'convertMany',
    runtime: 'Node.js',
    unreleased: true,
    signature:
      'convertMany(input: ConvertInput, recipes: Record<string, ConvertRecipe>, options?: ConvertOptions): Promise<Readonly<Record<string, ConvertResult>>>',
    summary: 'Make named files from one image. The upload options need a version after 0.33.0.',
    parameters: [pictureInput, recipes, streamLength, ...uploadOptions],
    fields: resultFields,
    returns: 'One ConvertResult per name. Read the fields below on each result.',
    example: `import { writeFile } from 'node:fs/promises'
import { convertMany } from 'purejsimage/convert'

const { large, square } = await convertMany('photo.jpg', {
  large: { format: 'webp', width: 1024, metadata: 'basic', color: 'keep' },
  square: { format: 'jpeg', width: 200, height: 200, fit: 'cover', metadata: 'none' },
}, { describe: true })
await writeFile('large.webp', large.bytes)
await writeFile('square.jpg', square.bytes)
console.log(large.height, square.height)`,
    expected: 'Writes both files and prints `632 200`.',
    pitfall: 'One recipe that cannot be made fails the call, and you get none of the files.',
    memory:
      'Compatible outputs can share a decode. The limit includes files retained from earlier passes.',
    related: ['convert', 'explain-convert-many', 'encode-to-size'],
    source: 'src/convert/node.ts',
    guide: uploadGuide,
  },
  {
    id: 'explain-convert',
    name: 'explainConvert',
    runtime: 'Node.js',
    unreleased: true,
    signature:
      'explainConvert(input: ConvertInput, recipe: ConvertRecipe, options?: ExplainConvertOptions): Promise<ConvertPlan>',
    summary:
      'Plan one conversion from headers. Detailed source and loss reporting needs a version after 0.33.0.',
    parameters: [
      pictureInput,
      {
        name: 'recipe',
        type: 'ConvertRecipe',
        description: 'Use the same recipe as convert, including metadata and color.',
      },
      ...uploadOptions,
      streamLength,
      {
        name: 'options.destination',
        type: "'collect' | 'sink'",
        default: 'collect',
        description:
          'Plan for returned bytes or a sink without opening it. A plan does not run verification.',
      },
    ],
    returns:
      'Read width, height, kind, exact, unchanged, report, reads and memory. mimeType can depend on the pixels. managedMemory and strategy are optional on a single plan.',
    fields: [...sourceFields, ...planFields],
    example: `import { explainConvert } from 'purejsimage/convert'
import { rasterizeSvg } from 'purejsimage/svg'

const pixels = rasterizeSvg('<svg width="8" height="8"><circle cx="4" cy="4" r="3"/></svg>')
console.log((await explainConvert(pixels, { format: 'png' })).width)

const plan = await explainConvert('photo.jpg',
  { format: 'webp', width: 320, metadata: 'none' },
  { describe: true }
)
console.log(plan.source.format, plan.width, plan.height)
for (const change of plan.changes) {
  console.log(change.code, change.loss, change.from, change.to, change.because,
    change.possible ? 'possible' : 'planned')
}`,
    expected: 'Prints `8` and `jpeg 320 197` followed by changes including RESIZED.',
    pitfall:
      'A plan cannot detect every damaged scan or predict every effect of a file size limit.',
    memory:
      'The decoder estimate alone omits other buffers. Ask for maxManagedBytes to check the whole job.',
    related: ['convert', 'explain-convert-many', 'memory-budget'],
    source: 'src/convert/node.ts',
    guide: memoryGuide,
  },
  {
    id: 'explain-convert-many',
    name: 'explainConvertMany',
    runtime: 'Node.js',
    unreleased: true,
    signature:
      'explainConvertMany(input: ConvertInput, recipes: Record<string, ConvertRecipe>, options?: ConvertOptions): Promise<ConvertManyPlan>',
    summary:
      'Plan the passes and peak managed bytes for named outputs. Import from purejsimage/convert. This needs a version after 0.33.0.',
    parameters: [pictureInput, recipes, streamLength, ...uploadOptions],
    returns:
      'One ConvertManyPlan. Read outputs by recipe name and check managedMemory for the whole batch.',
    fields: [
      {
        name: 'outputs',
        type: 'Readonly<Record<string, ConvertPlan>>',
        description: 'A plan per output. The peak includes files kept across passes.',
      },
      ...planFields,
    ],
    example: `import { convertMany, explainConvertMany } from 'purejsimage/convert'

const recipes = {
  thumb: { format: 'jpeg', width: 160, metadata: 'basic' },
  page: { format: 'jpeg', width: 640 }
}
const options = { maxManagedBytes: 32 * 1024 * 1024, describe: true, verify: true }
const plan = await explainConvertMany('photo.jpg', recipes, options)
console.log(plan.managedMemory.status, plan.strategy.repeat)
console.log(plan.managedMemory.requiredBytes, plan.strategy.passes.length)
if (plan.managedMemory.status === 'fits') {
  const files = await convertMany('photo.jpg', recipes, options)
  console.log(files.thumb.width, files.page.width)
}`,
    expected: 'Prints `fits none`, the byte bound and pass count, then `160 640`.',
    pitfall:
      'Separate estimates can miss files still in memory. Pass all recipes together and keep the limit on convertMany.',
    memory: 'The planner can use another pass to fit a smaller budget. Stop on over or unknown.',
    related: ['convert-many', 'explain-convert', 'memory-budget'],
    source: 'src/convert/node.ts',
    guide: memoryGuide,
  },
  {
    id: 'memory-budget',
    name: 'MemoryBudget',
    runtime: 'Node.js',
    unreleased: true,
    signature: 'new MemoryBudget(bytes: number)',
    summary:
      'Share a managed memory limit across concurrent conversions. Import from purejsimage/convert. This needs a version after 0.33.0.',
    parameters: [
      {
        name: 'bytes',
        type: 'number',
        description: 'Positive whole number of bytes reserved across calls at one time.',
      },
    ],
    returns: 'Pass the same instance as options.memoryBudget to convert or convertMany.',
    fields: [
      { name: 'maxBytes', type: 'number', description: 'Limit shared by the calls.' },
      {
        name: 'usedBytes',
        type: 'number',
        description: 'Bytes currently reserved, including header inspection.',
      },
    ],
    example: `import { readFile } from 'node:fs/promises'
import { convert, MemoryBudget } from 'purejsimage/convert'

const memoryBudget = new MemoryBudget(32 * 1024 * 1024)
const file = new Blob([await readFile('photo.jpg')])
async function resize(width) {
  return convert(file.stream(), { format: 'jpeg', width }, {
    inputBytes: file.size, memoryBudget
  })
}
const [a, b] = await Promise.all([resize(320), resize(640)])
console.log(a.width, b.width, memoryBudget.usedBytes)`,
    expected: 'Prints `320 640 0`.',
    pitfall:
      'Create the budget outside the handler. For a baseline JPEG stream, pass its exact inputBytes. Discard partial writes after an abort.',
    memory:
      'Calls wait in order. A job fails as soon as it is known to exceed the budget. Inspection can need space first. Never await another job on this budget inside a sink. It could wait forever. Allow separate space for inputs, stream queues and completed files.',
    related: ['convert', 'explain-convert-many'],
    source: 'src/convert/budget.ts',
    guide: memoryGuide,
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
    signature:
      'locate(part: ImageInput | URL | PictureAddress | DrawnPage, options: LocateOptions): Promise<LocateResult>',
    summary:
      'Find a picture inside another one, also when it was resized, turned, mirrored or saved again.',
    parameters: [
      {
        name: 'part',
        type: 'ImageInput | URL | PictureAddress | DrawnPage',
        description:
          'The crop or copy to look for. An address such as `{ file, page: 2 }` names one picture of a file.',
      },
      {
        name: 'options.in',
        type: 'ImageInput | URL | PictureAddress | DrawnPage',
        description:
          'The picture to search. For a whole PDF page, pass the result of `await paper.draw(3)`.',
      },
      {
        name: 'options.part, options.whole',
        type: 'SelectionOptions',
        default: 'the only image of each file',
        description:
          'What to read on each side. Choose an image with `dataset`, `page` or `frame`, a plane with `at`, `channel`, `component` or `axes`, and an area with `region` or a stored `level`. `kind` says what the samples mean, and `stored` takes the numbers as they are in the file. With `tolerantDecoding` set to `partial`, a damaged JPEG gives the rows that can be read. `name`, `companions`, `reader` and `limits` work as in `inspect()`. A `signal` here stops the reading of that side only.',
      },
      {
        name: 'options.sheet',
        type: 'boolean',
        default: 'false',
        description:
          'Also draw a PNG to check the answer by eye: the part, the same place in the whole, turned and scaled to match, and the difference.',
      },
      signal,
    ],
    returns:
      'A promise for an object. `no` and `unclear` have only `answer`, `reason` and the `sheet` you asked for. Positions count pixel edges from the top left, so the first pixel has its center at (0.5, 0.5).',
    fields: [
      {
        name: 'answer',
        type: "'yes' | 'no' | 'unclear'",
        description: '`unclear` means that the pictures have too little detail to tell.',
      },
      { name: 'reason', type: 'string', description: 'One or two sentences about the answer.' },
      {
        name: 'kind',
        type: "'copy' | 'variant' | 'shared'",
        description:
          '`copy`: most of the part agrees. `variant`: details line up, but the pixels differ. `shared`: the pictures have only an area in common.',
      },
      {
        name: 'corners',
        type: '{ x, y }[]',
        description:
          'The four corners of the part in pixels of the whole, clockwise from the top left of the part. They can lie outside.',
      },
      {
        name: 'turn, mirrored',
        type: 'number, boolean',
        description: 'Degrees clockwise, after the part was mirrored left to right.',
      },
      {
        name: 'scale',
        type: 'number',
        description: 'The length in the whole of one pixel of the part.',
      },
      { name: 'inverted', type: 'boolean', description: 'Light and dark are swapped.' },
      {
        name: 'inside',
        type: 'number',
        description: 'The fraction of the part that lies inside the whole, from 0 to 1.',
      },
      {
        name: 'same',
        type: 'number',
        description:
          'The fraction of blocks with detail that agree, where the pictures overlap. It does not measure how exact the position is.',
      },
      {
        name: 'share',
        type: 'number',
        description:
          'The fraction of the whole part with matching detail. Blank areas count as nothing.',
      },
      {
        name: 'regions',
        type: '{ x, y, width, height }[]',
        description: 'The areas that match, in pixels of the part. They are approximate.',
      },
      {
        name: 'matrix',
        type: '{ a, b, c, d, tx, ty, g?, h? }',
        description:
          'The numbers behind `toWhole`, which stay when you save the result as JSON. A point goes to `a*x + b*y + tx` and `c*x + d*y + ty`, both divided by `1 + g*x + h*y`.',
      },
      {
        name: 'toWhole(x, y), toPart(x, y)',
        type: '{ x, y }',
        description: 'Turn a point of one picture into a point of the other one.',
      },
      {
        name: 'sheet',
        type: '{ bytes, mimeType, width, height }',
        description:
          'Only with `sheet: true`. On `unclear` it shows the positions that came closest, marked as rejected.',
      },
    ],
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
    related: ['find-copies', 'compare', 'open-view'],
    source: 'src/locate/input.ts',
    guide: { href: packageGuide('locate'), label: 'Read the position and compare after alignment' },
  },
  {
    id: 'find-changes',
    name: 'findChanges',
    runtime: 'Node.js',
    signature:
      'findChanges(old: string | ImageInput | Iterable<ImageInput>, next: string | ImageInput | Iterable<ImageInput>, options?: FindChangesOptions): Promise<FindChangesReport>',
    summary:
      'Say what changed between two folders of pictures, two PDF files or two pictures: same, edited, another picture, moved, new, gone or unclear.',
    parameters: [
      {
        name: 'old, next',
        type: 'string | ImageInput | Iterable<ImageInput | NamedInput>',
        description:
          'The two versions: a folder, a list of files, one PDF file or one picture. Both have to be of the same kind. A browser takes `File` objects, bytes and lists of them.',
      },
      {
        name: 'options.sheet',
        type: 'boolean',
        default: 'false',
        description: 'Also draw a PNG with old and new next to each other, for up to 40 places.',
      },
      {
        name: 'options.pictures',
        type: 'boolean',
        default: 'false',
        description:
          'Also give each changed part as two PNG files in `parts`. Their names end in `-old.png` and `-new.png`.',
      },
      {
        name: 'options.onProgress',
        type: '(event) => void',
        default: 'undefined',
        description: 'Called with `completed`, `total` and `file` before each picture.',
      },
      signal,
    ],
    returns:
      'A promise for an object with `summary`, `counts`, `failed` and `notes`. For folders `kind` is `pictures`, and `pictures` has one entry for each picture. For PDF files `kind` is `documents`, with `words`, `figures`, `moved` and `pages`.',
    example: `import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage'
import { findChanges } from 'purejsimage/changes'

const old = await convert('galaxy.jpg', { format: 'jpeg', width: 800 })
const next = await convert('galaxy.jpg', { format: 'webp', width: 400 })
await writeFile('old.jpg', old.bytes)
await writeFile('new.webp', next.bytes)

const report = await findChanges('old.jpg', 'new.webp')
console.log(report.summary)`,
    expected: `${galaxy} The code prints \`1 picture: 1 same\`.`,
    pitfall:
      '`unclear` is no change and no proof of a copy. Read `reason` and look at both pictures. Files that cannot be read are in `failed`.',
    memory: 'Holds one pair of pictures at a time, and a view of 64 pixels of each other one.',
    related: ['compare', 'find-copies', 'locate'],
    source: 'src/changes/node.ts',
    guide: { href: packageGuide('compare'), label: 'Read the words for each change' },
  },
  {
    id: 'find-copies',
    name: 'findCopies',
    runtime: 'Node.js',
    signature:
      'findCopies(input: string | Iterable<ImageInput>, options?: CopyOptions): Promise<CopyReport>',
    summary:
      'Group the copies in a folder, or find where one picture is used. Looks inside PDF, PSD and TIFF files too.',
    parameters: [
      {
        name: 'input',
        type: 'string | Iterable<ImageInput | NamedInput | PictureAddress>',
        description:
          'A folder, or a list of paths, bytes, `File` objects, `{ name, input }` pairs or picture addresses. A folder gives absolute paths. A list keeps relative paths, so open them from the same working directory. A browser takes only the list, without paths.',
      },
      {
        name: 'options.of',
        type: 'ImageInput | PictureAddress',
        default: 'undefined',
        description:
          'Look for this picture only. The answer is in `places`, and `groups` and `links` stay empty.',
      },
      {
        name: 'options.index',
        type: 'string | Uint8Array | File | FileSystemFileHandle',
        default: 'undefined',
        description:
          'Reuse results for unchanged files. Node.js takes a path. A browser takes the `index` of the last report, or a writable file handle. A search can reopen candidates to check their pixels.',
      },
      {
        name: 'options.maxChecks',
        type: 'number',
        default: '128, or fewer after several misses',
        description:
          'Check up to this many candidates of `of`, from 1 to 1024. With a number, misses do not stop the search.',
      },
      {
        name: 'options.maxEntriesPerFile',
        type: 'number',
        default: '4096',
        description: 'How many pictures to read from one file, from 1 to 65536.',
      },
      {
        name: 'options.sheet',
        type: 'boolean',
        default: 'false',
        description:
          'Also draw a PNG. With `of` it shows your picture, each place where it occurs, turned and scaled to match, and the difference, for the first 20 places. Without `of` it shows the groups with their numbers and names, at most 160 pictures.',
      },
      {
        name: 'options.onProgress',
        type: '(event) => void',
        default: 'undefined',
        description:
          'Called with `phase` (`read`, `index`, `search` or `verify`), `file`, `completed` and `total`. A run can skip phases.',
      },
      signal,
    ],
    returns: 'A promise for an object with these lists.',
    fields: [
      {
        name: 'groups',
        type: '{ name, names, pictures, links }[]',
        description:
          'Pictures that are copies of each other. `names` has the names of the pictures, `name` is the first of them, and `pictures` has addresses for `openView()` or `convert()`. Two pictures can be connected through a third.',
      },
      {
        name: 'places',
        type: '{ picture, box, ... }[]',
        description:
          'Where `of` occurs, the closest agreement first. `box` is `{ x, y, width, height }` in pixels of `picture`, cut at its edges. `page` is the page of a PDF, and `region` the place of a figure on it, for `cite` or `view --zoom`. The other names are those of a link. When `of` is in the input, it finds itself as `identical`.',
      },
      {
        name: 'links',
        type: '{ from, to, ... }[]',
        description:
          'Every pair that was found, also pairs that are no copies. The names that follow describe one link or place.',
      },
      {
        name: 'kind',
        type: 'string',
        description:
          'Copies: `identical`, `equal-pixels`, `resized`, `reencoded`, `turned`, `mirrored`, `inside` for a crop, and `edited`. Only in `places`: `contains` for a file that is a part of your picture. Not copies: `shared` for an area in common, `variant` for another version, and `separate-shot`.',
      },
      {
        name: 'foundBy',
        type: "'bytes' | 'pixels' | 'hash' | 'locate'",
        description: 'What found the pair.',
      },
      {
        name: 'reason',
        type: 'string',
        description: 'Why two photos count as separate shots. Only with that `kind`.',
      },
      {
        name: 'corners, turn, mirrored, scale, inverted, same, share',
        type: 'see locate()',
        description: 'The position of `from` in `to`, or of your picture in the place.',
      },
      {
        name: 'files',
        type: '{ name, picture, width, height, format, byteLength, ... }[]',
        description:
          'Each picture that was read. When known, it also has the `page` of a PDF, the `region` of a figure on it, `jpegQuality`, `exifDate`, `originalDate`, `imageNumber` of the camera, a `note`, and `reduced` for a large JPEG that was read at a smaller size.',
      },
      {
        name: 'failed',
        type: '{ file, name?, message }[]',
        description:
          'Files that could not be read, and single pictures of a file with their `name`. The others are still compared.',
      },
      {
        name: 'truncated',
        type: '{ file, read }[]',
        description:
          'Files with more pictures than the first `read`. Raise `maxEntriesPerFile` to read them all.',
      },
      {
        name: 'unchecked',
        type: 'number',
        description:
          'How many candidates of `of` were not checked. `maxChecks` sets how many are. 0 without `of`.',
      },
      {
        name: 'notes',
        type: 'string[]',
        description: 'What else can explain a missing copy, and what to set to check more.',
      },
      {
        name: 'reused',
        type: 'number',
        description: 'How many pictures came from the index.',
      },
      {
        name: 'index',
        type: 'Uint8Array | File | FileSystemFileHandle',
        description: 'Only in a browser. Pass it to the next call.',
      },
      {
        name: 'sheet',
        type: '{ bytes, mimeType, width, height }',
        description: 'Only with `sheet: true`, when a place or a group was found.',
      },
    ],
    example: `import { writeFile } from 'node:fs/promises'
import { convert, findCopies } from 'purejsimage'

const small = await convert('galaxy.jpg', { format: 'webp', width: 400 })
await writeFile('small.webp', small.bytes)

const report = await findCopies(['galaxy.jpg', 'photo.jpg', 'small.webp'])
console.log(report.failed, report.notes)
for (const group of report.groups) console.log(group.names)

const { places, failed, notes } = await findCopies(['galaxy.jpg', 'photo.jpg'], { of: 'small.webp' })
console.log(failed, notes)
for (const place of places) console.log(place.picture, place.box)`,
    expected: `${galaxy} Use any other picture as \`photo.jpg\`. The code prints the names of the two copies, then \`galaxy.jpg\` with a box that covers all of it.`,
    pitfall:
      'Read `notes` and `failed` before you treat the list as complete. They tell you what was skipped and which files could not be read.',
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
    id: 'open-pdf-pages',
    name: 'openPdfPages',
    runtime: 'Node.js',
    signature: 'openPdfPages(input: ImageInput, options?: OpenOptions): Promise<PdfPages>',
    summary:
      'Draw a PDF page or read its words and their boxes. Import from `purejsimage/pdf-pages` in Node.js and browsers.',
    parameters: [
      {
        name: 'input',
        type: 'ImageInput',
        description:
          'A File, Blob, ArrayBuffer, Uint8Array or ImageSource. Node.js also takes a path.',
      },
      {
        name: 'options.fonts',
        type: "Record<string, Uint8Array> | 'system'",
        description:
          'Fonts for a PDF without its own: font bytes by name, or `system` in Node.js for the fonts of the computer.',
      },
      {
        name: 'options.limits',
        type: 'InspectionLimits',
        description: 'Limit input bytes, working memory, pixels and decoded bytes.',
      },
      signal,
    ],
    returns: 'An open PDF. Page numbers start at one.',
    fields: [
      { name: 'pages', type: 'array', description: 'Page numbers, rotations and sizes in points.' },
      {
        name: 'draw(page, options)',
        type: 'Promise<DrawnPage>',
        description:
          'Choose width, height or scale and an optional region in scaled pixels. Pass the result to convert, openView or openImage.',
      },
      {
        name: 'text(page, options)',
        type: 'Promise<{ width, height, lines, notes }>',
        description:
          'Use the same size as draw. Each word in lines has the form [text, x, y, width, height] in pixels of the result.',
      },
      {
        name: 'close()',
        type: 'void',
        description: 'Release the document. A drawn page stays readable.',
      },
    ],
    example: `import { openPdfPages } from 'purejsimage/pdf-pages'
import { convert } from 'purejsimage'
import { writeFile } from 'node:fs/promises'

const paper = await openPdfPages('paper.pdf')
try {
  const page = await paper.draw(1, { width: 952 })
  console.log(page.notes)
  await writeFile('page.png', (await convert(page, { format: 'png' })).bytes)
} finally {
  paper.close()
}`,
    expected:
      'With paper.pdf in the working directory, this writes page.png at 952 pixels wide and prints any drawing notes.',
    pitfall:
      'Check notes for missing fonts or skipped details. A scan without a text layer needs OCR.',
    memory:
      'The reader holds the PDF in memory and draws RGB bands. Pass a region to draw just a detail.',
    related: ['inspect', 'convert', 'open-view'],
    source: 'src/pdf-pages/index.ts',
    guide: { href: packageGuide('draw-pdf-pages'), label: 'Zoom, fonts and word boxes' },
  },
  {
    id: 'open-view',
    name: 'openView',
    runtime: 'Node.js',
    signature:
      'openView(input: ImageInput | URL | PictureAddress | DrawnPage, options?: OpenViewOptions): Promise<OpenView>',
    summary:
      'Show a large image to a vision model. Gives an overview, says what is too small to read in it, and zooms.',
    parameters: [
      { ...input, type: 'ImageInput | URL | PictureAddress | DrawnPage' },
      {
        name: 'options.for',
        type: 'string',
        default: 'claude',
        description:
          'The model that gets the pictures: `claude`, `gpt` or a full name such as `claude-opus-5-6`. It decides their size.',
      },
      {
        name: 'options.maxEdge, options.maxTokens',
        type: 'number',
        default: 'the limits of the model',
        description:
          'Your own limits for each picture. `maxEdge` takes 64 to 8192 pixels, and `maxTokens` 16 to 65,536.',
      },
      {
        name: 'options.dataset, options.page, options.frame, options.at, options.channel, options.component, options.axes',
        type: 'number | string | object',
        default: 'the default picture or a request to choose one',
        description:
          'Choose an image, a page of a PDF, a frame, a plane, a channel, one value of each pixel or the two axes to show.',
      },
      {
        name: 'options.range',
        type: "[black, white] | 'auto'",
        default: 'the 1st and 99th percentile of measured values',
        description:
          'The values that become black and white. Every zoom keeps them. With version 0.31.0 or newer, a gray DICOM frame uses the window of the file, and `auto` measures the values instead.',
      },
      {
        name: 'options.background',
        type: 'string',
        default: 'white, black or gray, whichever shows more',
        description: 'A color such as `#ffffff` behind transparent parts.',
      },
      {
        name: 'options.kind, options.stored',
        type: 'string, boolean',
        default: 'what the file says',
        description:
          'Treat the samples as `color`, `values`, `mask` or `labels`. `stored: true` shows the numbers as they are in the file.',
      },
      {
        name: 'options.tolerantDecoding',
        type: "boolean | 'partial'",
        default: 'true',
        description:
          "`'partial'` shows the rows of a damaged JPEG that can be read. The rest is gray, and a note says how many rows are whole.",
      },
      {
        name: 'options.store',
        type: "'memory' | 'disk'",
        default: 'memory',
        description: 'Where smaller copies go that the file does not hold. See Memory use.',
      },
      {
        name: 'options.name, options.companions, options.reader, options.limits',
        type: 'string | File[] | object',
        default: 'undefined',
        description: 'Open the file as `inspect()` does. `limits` also takes `maxWorkingBytes`.',
      },
      signal,
    ],
    returns:
      'A promise for an open view. Every position counts pixels of the upright picture in the file, from 0.',
    fields: [
      {
        name: 'width, height',
        type: 'number',
        description: 'The size of the upright picture in the file.',
      },
      {
        name: 'overview',
        type: 'ViewPicture',
        description: 'All of the image, as large as the model takes.',
      },
      {
        name: 'hidden',
        type: 'string',
        description:
          'What cannot be seen in the overview. Give this text to the model with the picture.',
      },
      {
        name: 'fullSizeEdge',
        type: 'number',
        description: 'The side of the largest square that `zoom` shows at full size.',
      },
      {
        name: 'notes',
        type: 'string[]',
        description: 'What was decided about the file, and warnings about repeated reads.',
      },
      {
        name: 'zoom({ x, y, width, height })',
        type: 'Promise<ViewPicture>',
        description: 'One part, at full size when it fits. Small parts are enlarged.',
      },
      {
        name: 'tiles({ maxTiles })',
        type: 'AsyncIterable<ViewPicture>',
        description:
          'Every part at full size. `count`, `tokens` and `regions` are known before the first one is made. More than 40 parts need a larger `maxTiles`.',
      },
      {
        name: 'toFile(x, y), fromFile(x, y)',
        type: '{ x, y }',
        description:
          'From a pixel of the overview to one of the file, and back. `toFile` also gives `stored`, the place in the rows of a photo that is stored turned. `fromFile` gives `undefined` for a pixel that is not shown.',
      },
      { name: 'close()', type: 'Promise<void>', description: 'Close the file.' },
      {
        name: 'ViewPicture: bytes, mimeType, width, height',
        type: 'Uint8Array, string, number',
        description: 'The PNG or JPEG for the model.',
      },
      {
        name: 'ViewPicture: tokens',
        type: 'number',
        description: 'An estimate from the rule of the vendor.',
      },
      {
        name: 'ViewPicture: region, scale',
        type: 'object, number',
        description:
          'The part of the file that it shows, which can be a little larger than you asked, and the pixels of the file under one pixel. Below 1 it is enlarged.',
      },
      {
        name: 'ViewPicture: shows, hidden',
        type: 'string',
        description: 'Sentences about what is in the picture and what is lost in it.',
      },
      {
        name: 'ViewPicture: position',
        type: '{ x, y, px?, py? }[]',
        description:
          'Formulas for the way back to the file, for a model that calculates. A long page that is cut into strips has one for each strip, and `px` and `py` say where the strip is.',
      },
      {
        name: 'ViewPicture: range, unit, background',
        type: '[number, number], string, string',
        description:
          'The values that became black and white with their unit, and the color behind transparent parts. Each is left out when there is none.',
      },
      {
        name: 'ViewPicture: toFile(x, y), fromFile(x, y)',
        type: '{ x, y }',
        description: 'The same as on the view, for this picture.',
      },
    ],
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
    related: ['find-copies', 'preview', 'open-image', 'open-pdf-pages'],
    source: 'src/view/open-view.ts',
    guide: {
      href: packageGuide('view'),
      label: 'Sizes for each model, tiles and the shell command',
    },
  },
  {
    id: 'compare',
    name: 'compare',
    runtime: 'Node.js',
    signature: 'openImage(after).compare({ with: before, ...options }): Chain',
    summary:
      'List what changed between two pictures and draw it. It can line them up first. 0.29.0 has only `with`, for steps from `openImage()`, and `size`.',
    parameters: [
      {
        name: 'with',
        type: 'ImageInput | URL | PictureAddress | DrawnPage | Chain',
        description:
          'The earlier picture. Pass a file, a drawn page, an address such as `{ file, page: 2 }` or steps from `openImage()`.',
      },
      {
        name: 'align',
        type: "'auto'",
        default: 'undefined',
        description:
          'Find the position of this picture in the other one and compare the overlap. It stops with a reason when the position is not clear. Without it, both need the same size.',
      },
      {
        name: 'tolerance',
        type: 'number',
        default: 'estimated from the noise of 8-bit pictures',
        description:
          'A pixel differs when a component differs by more than this. Set 0 to see every difference. Any number turns the estimate off.',
      },
      {
        name: 'ignore',
        type: '{ x, y, width, height }[]',
        default: 'undefined',
        description: 'Up to 128 areas of this picture to leave out, such as a clock.',
      },
      {
        name: 'size',
        type: 'number',
        default: '1568',
        description:
          'The longest side of the picture of the difference, from 64 to 8192. It does not change the numbers.',
      },
    ],
    returns:
      'A chain. `table()` gives the numbers. Its first row covers the whole picture, and up to 20 more rows give the largest changed places. `file()` gives a PNG with both pictures and the difference: red for higher values, blue for lower ones. Read `report` of the table first. These are the columns.',
    fields: [
      {
        name: 'x, y, width, height',
        type: 'pixel',
        description: 'The place in this picture, in pixels of the file.',
      },
      { name: 'different', type: '0 to 1', description: 'The fraction of pixels that differ.' },
      {
        name: 'mean, largest',
        type: 'unit of the samples',
        description: 'The mean and the largest difference.',
      },
      {
        name: 'similarity',
        type: 'number',
        description:
          'Structural similarity, 1 for equal pictures. Only the first row has it. It needs an area of 7 by 7 pixels.',
      },
      {
        name: 'ciede2000',
        type: 'number',
        description: 'The mean color difference. Only for color pictures.',
      },
      {
        name: 'noise',
        type: '0 to 255',
        description:
          'The estimated noise from compression, resizing or scanning. Present only when some was found. Then the places and the picture show only what stands out. The first row counts every difference.',
      },
      {
        name: 'withX, withY, withWidth, withHeight',
        type: 'pixel',
        description: 'The same place in the other picture. This and the next names need `align`.',
      },
      {
        name: 'shiftX, shiftY, turn, scale, mirrored',
        type: 'pixel, degree, number',
        description: 'Where this picture sits in the other one. `mirrored` is 1 or 0.',
      },
      {
        name: 'variant',
        type: '1 or 0',
        description: '1 when the pictures are different versions of the same subject.',
      },
      {
        name: 'same, inside',
        type: '0 to 1',
        description: 'How well the position fits, as in `locate()`.',
      },
      {
        name: 'objects, matched, missed, extra, f1',
        type: 'number',
        description:
          'These take the place of the other numbers when both pictures hold numbered objects from `objects()`. An object that only this picture has is `extra`.',
      },
    ],
    example: `import { writeFile } from 'node:fs/promises'
import { openImage } from 'purejsimage'

const changes = openImage('after.png').compare({ with: 'before.png', align: 'auto' })
const [table, picture] = await Promise.all([changes.table(), changes.file()])

const [all, ...places] = table.rows()
console.log(all.different.toFixed(4), places.length)
for (const { x, y, width, height } of places) console.log(x, y, width, height)
await writeFile('changes.png', picture.bytes)`,
    expected:
      'Save https://purejsimage.com/demo-data/app/before.png and https://purejsimage.com/demo-data/app/after.png beside the script. It prints `0.0171 3`, then the places `100 308 84 33`, `532 215 40 44` and `305 43 30 30`, and writes changes.png.',
    pitfall:
      'The first row is the whole picture, so skip it when you list the changes. With an estimate of the noise, weak edits can be missing from the list. When it can, `table.report` estimates how large a solid mark must be to show at about 95 of 100 places. Add `changes.look({ sheet: true })` to see each place large, and set `tolerance: 0` to count every difference. Numbered objects take no `align`, `ignore` or `tolerance`.',
    memory:
      'Works in tiles, up to `limits.maxWorkingBytes`. Lining up uses views of up to 800 pixels a side.',
    related: ['locate', 'find-copies', 'open-image'],
    source: 'src/blocks/compare/block.ts',
    guide: {
      href: `${packageGuide('locate')}#compare-after-alignment`,
      label: 'Read the places, the noise and the alignment',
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
    pitfall:
      'For a missing choice read `error.inspection.code`. A preview has display colors. Use `readPoint()` or `extract()` for the numbers.',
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
