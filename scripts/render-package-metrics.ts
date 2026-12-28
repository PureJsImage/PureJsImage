import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  formatKibibytes,
  formatMebibytes,
  loadSize,
  type PackageMetric,
  type PackageMetricsDocument,
  packageMetricsPath,
  parsePackageMetrics,
  serializePackageMetrics,
} from './bundle-size.ts'

const repositoryDirectory = process.cwd()
const docsMetricsPath = join(repositoryDirectory, 'docs-astro/src/data/package-metrics.json')
const checkOnly = process.argv.includes('--check')

const targetById = (metrics: PackageMetricsDocument, id: string): PackageMetric => {
  const target = metrics.targets.find((candidate) => candidate.id === id)
  if (target === undefined) throw new Error(`Package metrics target is missing: ${id}`)
  return target
}

const renderScientificReaders = (metrics: PackageMetricsDocument): string => {
  const readersById = new Map(metrics.scientificReaders.map((reader) => [reader.id, reader]))
  const demoReaders = metrics.liveDemoReaderIds.map((id) => {
    const reader = readersById.get(id)
    if (reader === undefined) throw new Error(`Scientific demo references ${id}`)
    return `${reader.format} (\`${reader.packageExport}\`)`
  })
  return [
    '<a id="scientific-reader-package-surface"></a>',
    '',
    '### Scientific readers',
    '',
    `Import the **${metrics.scientificReaders.length} scientific readers** from \`purejsimage/scientific/readers/*\`. The [format table](formats.md#supported-formats) lists them by field.`,
    '',
    'Find imports and supported variants in the [scientific format reference](https://purejsimage.com/scientific-formats/), the [API reference](https://purejsimage.com/api/#scientific), and the machine-readable [capability manifest](../capabilities/manifest.json).',
    '',
    `The browser explorer includes sample files for ${demoReaders.join(', ')}. For other files, its generic tab uses the filename and media type to select likely readers, then checks a limited number of bytes to confirm the format. You can also select a reader yourself.`,
  ].join('\n')
}

const renderBundle = (metrics: PackageMetricsDocument): string => {
  const rows = [
    targetById(metrics, 'core'),
    targetById(metrics, 'codecs-web'),
    targetById(metrics, 'codecs-all'),
    targetById(metrics, 'scientific'),
    targetById(metrics, 'scientific-readers-all'),
  ]
  const wasmRawBytes = metrics.wasmAssets.reduce((sum, asset) => sum + asset.rawBytes, 0)
  return [
    '### Bundle size and npm package size',
    '',
    `Generated for ${metrics.package.name} ${metrics.package.version}. Use these imports to select an entry point; the table above also includes the geographic API and readers. Per-codec, per-reader, competitor, installed-package and WASM measurements are linked below. Core counts every file that a browser loads before the first call, with \`openImage()\` and \`run()\`. It leaves out the code that they, \`inspect()\` and \`convert()\` load on use. The other entries leave out \`openImage()\` and \`run()\`, because a bundler drops them when an app does not call them.`,
    '',
    '| Bundle | Import | Minified JS | gzip | Brotli |',
    '| --- | --- | ---: | ---: | ---: |',
    ...rows.map((target) => {
      const { minifiedJsBytes, gzipBytes, brotliBytes } = loadSize(target)
      const name = target.initialLoad === undefined ? target.name : 'Core API'
      return `| ${name} | \`${target.entry.packageExports?.join('; ') ?? target.entry.sourceEntries?.join(' + ') ?? '—'}\` | ${formatKibibytes(minifiedJsBytes)} | ${formatKibibytes(gzipBytes)} | ${formatKibibytes(brotliBytes)} |`
    }),
    '',
    `The ${metrics.wasmAssets.length} optional AVIF, JPEG, PNG, WebP, and resize accelerator assets total ${formatKibibytes(wasmRawBytes)} raw WASM and are loaded only through explicit accelerator imports. See the unpacked package total above; these assets are separate from the JavaScript transfer sizes.`,
    '',
    '[Complete size and footprint tables →](https://purejsimage.com/performance/#package-footprint) · [Machine-readable package metrics](../benchmark/generated/package-metrics.json)',
  ].join('\n')
}

const repository = 'https://github.com/PureJsImage/PureJsImage/blob/main'

interface Component {
  readonly target: string
  readonly name: string
  readonly guide: string
  readonly use: string
}

const components: Readonly<Record<string, readonly Component[]>> = {
  'Read, convert and measure': [
    {
      target: 'core',
      name: 'Core',
      guide: `${repository}/docs/index.md`,
      use: '`inspect`, `convert`, `openImage`, `run` and `createImageLibrary`',
    },
    {
      target: 'convert',
      name: 'Convert',
      guide: `${repository}/docs/convert.md`,
      use: 'A new size, format or byte limit in one call',
    },
    {
      target: 'blocks',
      name: 'Blocks',
      guide: `${repository}/docs/blocks.md`,
      use: 'Find, count, measure and draw objects',
    },
    {
      target: 'operations',
      name: 'Operations',
      guide: `${repository}/docs/operations-and-extensions.md`,
      use: 'Descriptions of each operation, and your own',
    },
  ],
  'Edit and encode images': [
    {
      target: 'codecs-web',
      name: 'Web codecs',
      guide: `${repository}/docs/formats.md#image-codecs`,
      use: 'JPEG, PNG, WebP and AVIF. Each one has its own import too',
    },
    {
      target: 'codecs-all',
      name: 'All stable codecs',
      guide: `${repository}/docs/formats.md#image-codecs`,
      use: 'Every codec in the table above except HEIC',
    },
    {
      target: 'worker',
      name: 'Web Worker',
      guide: `${repository}/docs/browser-support.md#run-a-thumbnail-in-a-web-worker`,
      use: 'Resize and encode away from the page',
    },
    {
      target: 'encode-to-size',
      name: 'Byte limits',
      guide: `${repository}/docs/image-pipeline.md#fit-a-file-under-a-byte-limit`,
      use: 'JPEG and WebP files under a size you choose',
    },
    {
      target: 'variants',
      name: 'Several sizes',
      guide: `${repository}/docs/image-pipeline.md#make-several-sizes-from-one-upload`,
      use: 'Many outputs from one read of the source',
    },
    {
      target: 'smart-crop',
      name: 'Smart crop',
      guide: `${repository}/docs/image-pipeline.md#pick-a-crop-or-trim-transparent-borders`,
      use: 'Pick a crop or trim transparent borders',
    },
    {
      target: 'text',
      name: 'Text',
      guide: `${repository}/docs/image-pipeline.md#add-text`,
      use: 'Draw text with a TrueType font',
    },
    {
      target: 'hdr',
      name: 'HDR',
      guide: `${repository}/docs/hdr-surgery.md`,
      use: 'Gain maps, PQ and HLG output',
    },
    {
      target: 'jpegxl-specialized',
      name: 'JPEG XL tools',
      guide: `${repository}/docs/jpeg-xl.md`,
      use: 'Exact JPEG recovery, 16-bit data and progressive reading',
    },
  ],
  'Science and maps': [
    {
      target: 'scientific',
      name: 'Scientific datasets',
      guide: `${repository}/docs/scientific-datasets.md#scientific-datasets`,
      use: 'Original values with axes and units',
    },
    {
      target: 'scientific-readers-all',
      name: 'All scientific readers',
      guide: 'https://purejsimage.com/scientific-formats/',
      use: 'Every scientific format. Each one has its own import too',
    },
    {
      target: 'scientific-writer-ome-zarr',
      name: 'OME-Zarr writer',
      guide: `${repository}/docs/ome-zarr-stack.md`,
      use: 'Calibrated stacks for microscopy',
    },
    {
      target: 'geo',
      name: 'Geographic rasters',
      guide: `${repository}/docs/scientific-datasets.md#geographic-rasters`,
      use: 'Map coordinates, windows and grids',
    },
    {
      target: 'geo-readers-all',
      name: 'All geographic readers',
      guide: 'https://purejsimage.com/geo/',
      use: 'GeoTIFF, GeoZarr, NetCDF and the rest',
    },
    {
      target: 'analysis',
      name: 'Analysis',
      guide: `${repository}/docs/built-in-analysis-operations.md`,
      use: 'Statistics, profiles, regions and projections',
    },
    {
      target: 'analysis-measurements',
      name: 'Verified measurements',
      guide: 'https://purejsimage.com/scientific/measurements/',
      use: 'Measure a region and check the saved result later',
    },
  ],
}

const renderComponents = (metrics: PackageMetricsDocument): string => {
  const wasmBytes = metrics.wasmAssets.reduce((sum, asset) => sum + asset.rawBytes, 0)
  const whole = targetById(metrics, 'purejsimage-all')
  const size = (bytes: number) => formatKibibytes(bytes).replace(' ', '&nbsp;')
  return [
    'Import only what you use. Sizes are for one import on its own, bundled for browsers.',
    '',
    ...Object.entries(components).flatMap(([group, rows]) => [
      `### ${group}`,
      '',
      '| Component | Import | What it is for | Minified | gzip |',
      '| --- | --- | --- | ---: | ---: |',
      ...rows.map(({ target: id, name, guide, use }) => {
        const target = targetById(metrics, id)
        const path = target.entry.packageExports?.[0]
        if (path === undefined) throw new Error(`Component ${id} has no public import`)
        const { minifiedJsBytes, gzipBytes } = loadSize(target)
        return `| [${name}](${guide}) | \`${path}\` | ${use} | ${size(minifiedJsBytes)} | ${size(gzipBytes)} |`
      }),
      '',
    ]),
    `Core, Convert and Blocks count all files that load before the first call. Code for a format or a step loads on use. The whole package is ${formatMebibytes(whole.unpackedPackageBytes)} unpacked and installs no other package. The ${metrics.wasmAssets.length} optional WASM files are ${formatMebibytes(wasmBytes)} together and load only when you import them.`,
  ].join('\n')
}

const replaceRegion = (source: string, id: string, content: string): string => {
  const start = `<!-- package-metrics:${id}:start -->`
  const end = `<!-- package-metrics:${id}:end -->`
  const startIndex = source.indexOf(start)
  const endIndex = source.indexOf(end)
  if (startIndex < 0 || endIndex < 0 || endIndex < startIndex) {
    throw new Error(`Missing package metrics markers for ${id}`)
  }
  const before = source.slice(0, startIndex + start.length)
  const after = source.slice(endIndex)
  return `${before}\n<!-- Generated by scripts/render-package-metrics.ts. Do not edit this block. -->\n${content}\n${after}`
}

const metrics = parsePackageMetrics(
  JSON.parse(await readFile(join(repositoryDirectory, packageMetricsPath), 'utf8')),
)
const expectedDocsMetrics = serializePackageMetrics(metrics)
const actualDocsMetrics = await readFile(docsMetricsPath, 'utf8').catch(() => undefined)
let docsMetricsMatch = false
if (actualDocsMetrics !== undefined) {
  try {
    docsMetricsMatch =
      serializePackageMetrics(parsePackageMetrics(JSON.parse(actualDocsMetrics))) ===
      expectedDocsMetrics
  } catch {
    docsMetricsMatch = false
  }
}
if (!docsMetricsMatch) {
  if (checkOnly) throw new Error('docs-astro/src/data/package-metrics.json is stale')
  await writeFile(docsMetricsPath, expectedDocsMetrics)
}

for (const [name, id, content] of [
  ['docs/scientific-datasets.md', 'scientific-readers', renderScientificReaders(metrics)],
  ['docs/performance-and-size.md', 'bundle', renderBundle(metrics)],
  ['README.md', 'components', renderComponents(metrics)],
] as const) {
  const path = join(repositoryDirectory, name)
  const current = await readFile(path, 'utf8')
  const expected = replaceRegion(current, id, content)
  if (current === expected) continue
  if (checkOnly) throw new Error(`${name} has stale package metrics`)
  await writeFile(path, expected)
}
