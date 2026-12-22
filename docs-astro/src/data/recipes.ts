import { docsUrl, docsVersion, sample } from './docs/catalog.ts'

export const recipes = [
  { task: 'thumbnail', page: '/resize-image-nodejs/', title: 'Make a JPEG thumbnail in Node.js' },
  {
    task: 'upload',
    page: '/compress-image-before-upload/',
    title: 'Fit a JPEG under 100 KB before upload',
  },
  {
    task: 'jimp',
    page: '/guides/migrate-from-jimp/',
    title: 'Move a Jimp avatar crop to PureJsImage',
  },
  {
    task: 'sharp',
    page: '/guides/migrate-from-sharp/',
    title: 'Move a Sharp preview to PureJsImage',
  },
  {
    task: 'lambda',
    page: '/blog/sharp-aws-lambda/',
    title: 'Test a Lambda thumbnail handler locally',
  },
  {
    task: 'gsf',
    page: '/scientific/gsf/',
    title: 'Measure a height difference on a HeLa cell section',
  },
  {
    task: 'html-jpeg',
    page: '/compress-image-before-upload/#html',
    title: 'Compress a JPEG in one HTML file with no build step',
  },
  {
    task: 'html-gsf',
    page: '/scientific/gsf/#html',
    title: 'Measure GSF heights in one HTML file with no build step',
  },
  {
    task: 'html-fits',
    page: '/scientific/fits/#html',
    title: 'Read a FITS plane in one HTML file with no build step',
  },
] as const

export function recipePath(page: string): string | undefined {
  const recipe = recipes.find((item) => item.page === page)
  if (recipe) return `/recipes/${recipe.task}.md`
}

// TODO: After the release that includes `readScientificValue`, switch this example to
// `readScientificValue(field, { x, y })`, which should bring it to about 8 lines. The README
// section, the homepage block and both GSF recipes (gsf and html-gsf) derive from it.
export const gsfHeights = `import { measureScientificPlane } from 'purejsimage/scientific'
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { gsfReader } from 'purejsimage/scientific/readers/gsf'

const file = await gsfReader.open(await createScientificPathContext('hela-z.gsf'))
try {
  const field = await file.openDataset('surface')
  // A 1 × 1 region holds one pixel, so its mean is the height stored there.
  async function height(x: number, y: number) {
    const { mean } = await measureScientificPlane(field, {
      plane: { displayAxes: ['x', 'y'], fixedIndices: [] },
      x, y, width: 1, height: 1, statistics: { mean: true },
    })
    if (mean === undefined) throw new Error(\`No height at (\${x}, \${y})\`)
    return mean
  }
  const a = await height(144, 81)
  const b = await height(81, 144)
  console.log(a.toExponential(), b.toExponential(), 'm')
  console.log(((a - b) * 1e9).toFixed(2), 'nm')
} finally {
  await file.close?.()
}`

// What gsfHeights prints. The README and homepage show the same lines.
export const gsfHeightsOutput = `1.3661323237101897e-6 1.3583223790192278e-6 m
7.81 nm`

// The homepage shows the browser form. Only the imports, file input and types differ.
export const gsfHeightsBrowser = gsfHeights
  .replace(
    "import { createScientificPathContext } from 'purejsimage/scientific/node'",
    "import { createScientificFileContext } from 'purejsimage/scientific/browser'",
  )
  .replace(
    "const file = await gsfReader.open(await createScientificPathContext('hela-z.gsf'))",
    `const response = await fetch('/hela-z.gsf')
const scan = new File([await response.blob()], 'hela-z.gsf')
const file = await gsfReader.open(createScientificFileContext(scan))`,
  )
  .replace('(x: number, y: number)', '(x, y)')

// The homepage shows these lines until a reader asks for the full code. Each one except the
// comment must appear in gsfHeightsBrowser, so the excerpt cannot drift from the code it runs.
const excerptComment = '// height(x, y) reads one pixel with measureScientificPlane().'
const browserLines = new Set(gsfHeightsBrowser.split('\n').map((line) => line.trim()))
export const gsfHeightsExcerpt = [
  "import { gsfReader } from 'purejsimage/scientific/readers/gsf'",
  '',
  'const file = await gsfReader.open(createScientificFileContext(scan))',
  "const field = await file.openDataset('surface')",
  excerptComment,
  'const a = await height(144, 81)',
  'const b = await height(81, 144)',
  "console.log(((a - b) * 1e9).toFixed(2), 'nm')",
]
  .map((line) => {
    if (line !== excerptComment && !browserLines.has(line))
      throw new Error(`gsfHeightsBrowser has no line ${JSON.stringify(line)}`)
    return line
  })
  .join('\n')

// One-file pages for tools that cannot run npm or a bundler. The import map sends each
// `purejsimage/...` import to the published package, so the imports match the npm docs.
export const cdnBase = `https://unpkg.com/purejsimage@${docsVersion}/`

// `show` prints a line on the page, below the imports.
const htmlPage = (title: string, script: string) => {
  const split = script.indexOf('\n\n')
  return `<!doctype html>
<meta charset="utf-8">
<title>${title}</title>
<script type="importmap">
{ "imports": { "purejsimage/": "${cdnBase}" } }
</script>
<pre id="output"></pre>
<script type="module">
${script.slice(0, split)}

const show = (...parts) => {
  document.querySelector('#output').textContent += parts.join(' ') + '\\n'
}
${script.slice(split + 1)}
</script>
`
}

export const htmlSamples = {
  jpeg: docsUrl(sample),
  gsf: docsUrl('/demo-data/scientific/hela/hela-z.gsf'),
  fits: docsUrl('/demo-data/scientific/synthetic-cube.fits'),
} as const

export const htmlJpeg = htmlPage(
  'Compress a JPEG',
  `import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

const images = createImageLibrary([jpegCodec])
const response = await fetch('${htmlSamples.jpeg}')
const photo = await images.open(await response.blob())
const resized = photo.autoOrient().resize({
  width: 1600,
  height: 1600,
  fit: 'inside',
  withoutEnlargement: true,
})
try {
  const result = await encodeToSize(resized.jpeg({ quality: 90 }), {
    maxBytes: 100_000,
    minQuality: 45,
    fallbackWidth: 640,
  })
  show(result.width, 'x', result.height, result.bytes, 'bytes')
  const image = document.createElement('img')
  image.src = URL.createObjectURL(new Blob([result.data], { type: 'image/jpeg' }))
  document.body.append(image)
} catch (error) {
  show(error.name, error.code, error.message)
}`,
)
export const htmlJpegOutput = '640 x 395 87611 bytes'

export const htmlGsf = htmlPage(
  'Measure two heights',
  gsfHeightsBrowser
    .replace("fetch('/hela-z.gsf')", `fetch('${htmlSamples.gsf}')`)
    .replaceAll('console.log(', 'show('),
)

export const htmlFits = htmlPage(
  'Read a FITS plane',
  `import { rasterBlockToNumericTile } from 'purejsimage/scientific'
import { createScientificFileContext } from 'purejsimage/scientific/browser'
import { fitsReader } from 'purejsimage/scientific/readers/fits'

const response = await fetch('${htmlSamples.fits}')
const cube = new File([await response.blob()], 'synthetic-cube.fits')
const file = await fitsReader.open(createScientificFileContext(cube))
try {
  const dataset = await file.openDataset('hdu-0')
  show(dataset.descriptor.axes.map((axis) => \`\${axis.id} \${axis.length}\`).join(', '))
  let min = Infinity
  let max = -Infinity
  let sum = 0
  let count = 0
  // Choose plane 1 of the third axis. Blocks arrive as strips of rows.
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [{ axisId: 'axis-3', index: 1 }],
  })) {
    const tile = rasterBlockToNumericTile(block)
    try {
      for (let y = 0; y < tile.height; y++) {
        const row = y * tile.rowStrideElements
        for (let x = 0; x < tile.width; x++) {
          const value = Number(tile.data[row + x])
          if (value < min) min = value
          if (value > max) max = value
          sum += value
          count++
        }
      }
    } finally {
      tile.release()
    }
  }
  show('min', min, 'max', max, 'mean', sum / count)
} finally {
  await file.close?.()
}`,
)
export const htmlFitsOutput = `x 128, y 96, axis-3 3
min 2.75 max 245.75 mean 126.18623860677083`
