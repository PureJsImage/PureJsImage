import type { Chapter } from './types.ts'
import { workflows } from './workflows.ts'

const finding = workflows.find(({ id }) => id === 'find-and-compare')
/** Follows the name of a page about the calls that find and compare pictures. */
export const upcoming = finding?.unreleased ? ' (unreleased)' : ''

export const introduction: Chapter = {
  id: 'index',
  title: 'PureJsImage documentation',
  summary:
    'Resize, crop and convert photos in Node.js and browsers. Use PureJsImage to share image code across runtimes or deploy without native binaries.',
  runtime: 'Node.js',
  sections: [
    {
      id: 'first-crop',
      title: 'Make a square thumbnail',
      text: 'A profile photo needs to fill a square. Use `cover` to crop the edges and keep the subject in proportion. Switch to `inside` to keep the entire photo.',
      code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('lake.jpg')

await photo.autoOrient()
  .resize({ width: 160, height: 160, fit: 'cover' })
  .jpeg({ quality: 82 })
  .toFile('avatar.jpg')`,
      expected:
        'Open avatar.jpg. You should see a 160 × 160 JPEG with the left and right edges cropped. Only part of the sun remains.',
      links: [
        {
          href: '/playground/#width=160&height=160',
          label: 'Try this crop and move the focal point',
        },
        { href: '/docs/resize-and-crop/', label: 'Compare five resize modes' },
        { href: '/resize-image-nodejs/#file', label: 'Keep the whole photo inside 320 × 320' },
        { href: '/docs/browser/', label: 'Use a browser File or Blob' },
        { href: '/compress-image-before-upload/#try', label: 'Try a 100 KB upload limit' },
        { href: '/docs/input-limits/', label: 'Set limits for user uploads' },
      ],
    },
    {
      id: 'choose',
      title: 'Choose a starting point',
      text: 'For phone photos, apply the camera orientation before cropping. For upload limits, check the output bytes. A fixed quality setting gives different sizes for different pictures.',
      links: [
        { href: '/docs/convert/', label: 'Convert any image with one call' },
        { href: '/docs/blocks/', label: 'Find, count and measure objects' },
        {
          href: '/docs/find-and-compare/',
          label: `Find a picture in files or PDFs, or see what changed${upcoming}`,
        },
        { href: '/pdf/', label: 'Turn a PDF page into a picture and text' },
        { href: '/docs/api/inspect/', label: 'Find out what a file is' },
        { href: '/docs/orientation/', label: 'Fix a sideways photo' },
        { href: '/docs/compression/', label: 'Fit a JPEG into a byte limit' },
        { href: '/docs/transparency/', label: 'Avoid a black JPEG background' },
        { href: '/raw-pixels/', label: 'Work with Canvas or raw pixels' },
        { href: '/docs/science/', label: 'Read measurements from a scientific image' },
        { href: '/docs/agents/#skill', label: 'Set up Codex, Claude Code or another agent' },
      ],
    },
    {
      id: 'switching',
      title: 'Already using Jimp or Sharp?',
      text: 'If large JPEGs exhaust memory in Jimp, try passing the original file to PureJsImage for the resize. If you can deploy native binaries and speed matters most, Sharp was faster in our 12 MP JPEG test.',
      links: [
        { href: '/guides/jimp-webp/', label: 'Keep Jimp and add WebP' },
        { href: '/guides/migrate-from-jimp/', label: 'Move one avatar crop from Jimp' },
        { href: '/blog/sharp-aws-lambda/', label: 'Fix Sharp packaging on Lambda' },
        {
          href: '/blog/javascript-image-processing-benchmarks-2026/#measurements',
          label: 'Compare speed and peak memory',
        },
      ],
    },
  ],
  related: ['open', 'auto-orient', 'resize', 'jpeg', 'to-file'],
}

export const science: Chapter = {
  id: 'science',
  title: 'Scientific images',
  summary:
    'Use an image codec to make a preview. Choose a scientific reader when you need the original numbers, units or axes of a microscope, telescope or detector file.',
  runtime: 'Node.js',
  sections: [
    {
      id: 'quick',
      title: 'Find out what a file is and measure it',
      text: 'Install `purejsimage`, save the sample below as hela-z.gsf and save the code as an `.mjs` file. `inspect` finds the reader by itself. If the file holds several images or planes, `openImage` stops and lists the choices. In a browser, pass a File in place of the path.',
      code: `import { inspect, openImage } from 'purejsimage'

const { format, datasets } = await inspect('hela-z.gsf')
const [surface] = datasets
console.log(format, surface.width, surface.height, surface.sampleType, surface.components[0].unit)

const table = await openImage('hela-z.gsf').statistics().table()
const { min, max, mean } = table.row(0)
for (const value of [min, max, mean]) console.log(value.toExponential(3))`,
      expected:
        'The code prints `Gwyddion Simple Field 300 300 float32 m`, then the smallest height `1.288e-6`, the largest `1.430e-6` and the mean `1.359e-6`, all in metres.',
      links: [
        {
          href: '/demo-data/scientific/hela/hela-z.gsf',
          label: 'Sample height map of a HeLa cell',
        },
        {
          href: '/docs/image-inspector/',
          label: 'Preview a file, read one value or save an array',
        },
        { href: '/docs/blocks/', label: 'Count and measure objects' },
      ],
    },
    {
      id: 'numbers',
      title: 'Open a file with its own reader',
      text: 'Use a reader when you want a small bundle or many reads from one open file. Each format has its own import, named after the format: `purejsimage/scientific/readers/czi` exports `cziReader`, and `tiff` (also for OME-TIFF), `lif`, `nd2`, `fits`, `hdf5` and `mrc` work in the same way. This example also works in 0.28.0.',
      code: `import { measureScientificPlane } from 'purejsimage/scientific'
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { gsfReader } from 'purejsimage/scientific/readers/gsf'

const file = await gsfReader.open(await createScientificPathContext('hela-z.gsf'))
try {
  // A file can hold several images. This one has a single height map.
  console.log(file.datasets.map(({ id }) => id))
  const image = await file.openDataset(file.datasets[0].id)
  const { axes, components, sampleType } = image.descriptor
  for (const { id, length, unit, coordinates } of axes)
    console.log(id, length, coordinates.step, unit)
  console.log(sampleType, components[0].unit)

  // Show two axes. Fix any other axis, such as a channel or a depth, at one index.
  const others = axes.filter(({ id }) => id !== 'x' && id !== 'y')
  const fixedIndices = others.map(({ id }) => ({ axisId: id, index: 0 }))
  const { range, mean } = await measureScientificPlane(image, {
    plane: { displayAxes: ['x', 'y'], fixedIndices },
    range: { mode: 'dataset' },
    statistics: { mean: true },
  })
  for (const value of [range.min, range.max, mean]) console.log(value.toExponential(3))
} finally {
  await file.close?.()
}`,
      expected:
        'The code prints the name `surface`, two axes of 300 samples with a step of 8.33e-8 m, `float32 m`, then the smallest height `1.288e-6`, the largest `1.430e-6` and the mean `1.359e-6`, all in metres.',
      links: [
        {
          href: '/demo-data/scientific/hela/hela-z.gsf',
          label: 'Sample height map of a HeLa cell',
        },
        { href: '/recipes/gsf.md', label: 'Measure the height difference of two points' },
        { href: '/scientific-formats/', label: 'Find a format and copy its import' },
        { href: '/docs/medical-images/', label: 'Read DICOM and NIfTI files' },
        { href: '/docs/maps/', label: 'Read GeoTIFF maps and satellite images' },
      ],
    },
    {
      id: 'inspect',
      title: 'Files that need a second file',
      text: 'Check the required companion files of your format. For example, an ENVI header describes the data, but you also need the file that holds the samples.',
      links: [
        {
          href: '/docs/image-inspector/',
          label: 'Preview a file and read native values',
        },
        { href: '/scientific/', label: 'Inspect a sample or open a local file' },
        { href: '/scientific/envi/', label: 'Read an ENVI header and its data' },
        { href: '/scientific/astronomy/', label: 'Read a FITS cube or stack telescope images' },
      ],
    },
    {
      id: 'region',
      title: 'Read a region or a plane',
      text: 'A slide viewer only needs the visible region. For a volume, choose two display axes and a position along each remaining axis. If the file lives on a server, check whether it accepts HTTP range requests before downloading large data.',
      links: [
        { href: '/wsi/', label: 'Zoom into a pathology slide' },
        { href: '/scientific/volumes/', label: 'Select a cross-section' },
        { href: '/geo/', label: 'Inspect a GeoTIFF' },
        { href: '/xray/', label: 'See which file ranges a reader requests' },
      ],
    },
    {
      id: 'measure',
      title: 'Measure the original samples',
      text: 'A rendered PNG can lose precision or map intensities to display colors. Read the numeric samples before rendering if you need a measurement. The scientific application APIs are in alpha.',
      links: [
        { href: '/scientific/gsf/#cell', label: 'Compare two heights on a HeLa cell section' },
        { href: '/api/#entry-scientific-readers', label: 'Import a reader' },
        { href: '/api/#scientific', label: 'Read pixels and release blocks' },
        { href: '/scientific/platform/', label: 'Measure a region of interest' },
      ],
    },
    {
      id: 'repeat',
      title: 'Save and repeat a measurement',
      text: 'Move the peak boundaries on a Raman map and check how the ratio changes. Save the selected channels, result and validity mask. To run the examples locally, install `purejsimage`.',
      links: [
        { href: '/scientific/measurements/', label: 'Plan a measurement and check its cost' },
        { href: '/scientific/registered/', label: 'Measure EDS counts on a microscope image' },
        { href: '/scientific/raman/', label: 'Explore a WDF map and spectrum' },
        { href: '/scientific/eds/', label: 'Compare BCF map counts and the stored EDS spectrum' },
        { href: '/scientific/spectral-windows/', label: 'Calculate several spectral windows' },
        { href: '/scientific/hdf5/', label: 'Set a cache limit for decoded HDF5 chunks' },
        {
          href: '/scientific/ome-zarr-writing/',
          label: 'Write a calibrated Leica stack to OME-Zarr',
        },
        { href: '/scientific/reproducibility/', label: 'Verify the saved bundle' },
        { href: '/cli/', label: 'Install and use the local CLI' },
      ],
    },
  ],
  related: ['metadata', 'window', 'convert-pixel-format'],
}
