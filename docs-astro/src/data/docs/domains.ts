import type { Chapter } from './types.ts'

const repository = 'https://github.com/PureJsImage/PureJsImage/blob/main/'

export const medical: Chapter = {
  id: 'medical-images',
  title: 'Medical images: DICOM and NIfTI',
  summary:
    'Read DICOM and NIfTI files in Node.js or a browser. You get the stored samples, the pixel spacing in millimetres and the rule for Hounsfield units. PureJsImage is not validated for diagnostic use.',
  runtime: 'Node.js',
  sections: [
    {
      id: 'quick',
      title: 'Measure a CT slice and save a picture',
      text: 'Install `purejsimage`, save the sample below as ct-phantom.dcm and save the code as an `.mjs` file. `described` and the statistics are in Hounsfield units, by the slope and intercept in the file. In a region, `x` and `y` are the top left corner, counted from 0. In a browser, pass a File in place of the path.',
      code: `import { writeFile } from 'node:fs/promises'
import { openImage } from 'purejsimage'
import { preview, readPoint } from 'purejsimage/inspect'

const bone = await readPoint('ct-phantom.dcm', { x: 84, y: 64 })
console.log(bone.value, bone.described, bone.conversion.unit)

// The mean of 9 × 9 pixels.
const region = { x: 80, y: 60, width: 9, height: 9 }
const table = await openImage('ct-phantom.dcm').region(region).statistics().table()
console.log('Mean', table.row(0).mean)

// A soft tissue window with center 40 and width 400: -160 HU is black and 240 HU is white.
const tissue = await preview('ct-phantom.dcm', { range: [-160, 240] })
await writeFile('slice.png', tissue.bytes)`,
      expected:
        'The code prints `2024 1000 HU`, the stored number and the value of the bone insert, then `Mean 1000`. In slice.png the bone is white, water is dark gray and air is black.',
      links: [
        {
          href: '/demo-data/scientific/ct-phantom.dcm',
          label: 'Sample CT slice, 33 KB, computed and without patient data',
        },
        { href: '/docs/image-inspector/', label: 'All options of preview, readPoint and extract' },
      ],
    },
    {
      id: 'ct',
      title: 'Read the axes and the stored numbers',
      text: 'Use the reader itself when you need the axes, the metadata or many reads from one open file. It gives the stored numbers, so apply the slope and intercept yourself. This also works in 0.28.0.',
      code: `import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { measureScientificPlane, renderScientificPlane } from 'purejsimage/scientific'
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { dicomReader } from 'purejsimage/scientific/readers/dicom'

const file = await dicomReader.open(await createScientificPathContext('ct-phantom.dcm'))
try {
  const slice = await file.openDataset('image')
  const { axes, metadata } = slice.descriptor
  for (const { id, length, unit, coordinates } of axes)
    console.log(id, length, 'pixels of', coordinates.step, unit)

  // The mean of 9 × 9 stored numbers around (84, 64), as a value in Hounsfield units.
  const { slope = 1, intercept = 0, type = 'stored' } = metadata.storedValueTransform ?? {}
  const plane = { displayAxes: ['x', 'y'], fixedIndices: [] }
  const { mean } = await measureScientificPlane(slice, {
    plane,
    x: 80, y: 60, width: 9, height: 9,
    statistics: { mean: true },
  })
  console.log(mean * slope + intercept, type)

  // A soft tissue window with center 40 and width 400: -160 HU is black and 240 HU is white.
  const [center, windowWidth] = [40, 400]
  const min = (center - windowWidth / 2 - intercept) / slope
  const max = (center + windowWidth / 2 - intercept) / slope
  const picture = await renderScientificPlane(slice, {
    plane,
    range: { mode: 'explicit', min, max },
  })
  const { width, height } = picture
  const rgb = new Uint8Array(width * height * 3)
  for await (const row of picture.pixels) rgb.set(row.data, row.y * width * 3)
  const images = createImageLibrary([pngCodec])
  await images.fromRaw(rgb, { width, height, format: 'rgb8' }).png().toFile('slice.png')
} finally {
  await file.close?.()
}`,
      expected:
        'The code prints `y 128 pixels of 2 mm`, `x 128 pixels of 2 mm` and `1000 HU`, the bone insert. In slice.png the bone is white, water is dark gray and air is black.',
      links: [
        {
          href: '/demo-data/scientific/ct-phantom.dcm',
          label: 'Sample CT slice, 33 KB, computed and without patient data',
        },
      ],
    },
    {
      id: 'missing',
      title: 'Check what your file states',
      text: 'Without a rescale rule, the numbers have no unit and `storedValueTransform` is missing. Without pixel spacing, the axes have no `step` and no `unit`, so there is no size in millimetres. Many X-ray files store white as 0. For these, `metadata.monochromeInverted` is true. From 0.29.0 on, pictures show them the right way round. In 0.28.0, `renderScientificPlane()` draws a negative, so replace each byte with `255 - byte` there.',
    },
    {
      id: 'series',
      title: 'Read a scan that has one file for each slice',
      text: 'Put the slices of one CT or MR series in the folder `scan`. The reader sorts them by patient position, so the order of the names does not matter. It refuses mixed series, duplicates and uneven spacing. The dataset `volume` has the axes x, y and z. You can also show `x` with `z` or `y` with `z`.',
      code: `import { readdir } from 'node:fs/promises'
import { measureScientificPlane } from 'purejsimage/scientific'
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { createDicomSeriesReader } from 'purejsimage/scientific/readers/dicom'

const names = (await readdir('scan')).filter((name) => name.endsWith('.dcm'))
const [first, ...fileNames] = names
const reader = createDicomSeriesReader({ fileNames })
const file = await reader.open(await createScientificPathContext(\`scan/\${first}\`))
try {
  const volume = await file.openDataset('volume')
  const { axes, metadata } = volume.descriptor
  const { slope = 1, intercept = 0, type = 'stored' } = metadata.storedValueTransform ?? {}
  const z = axes.find((axis) => axis.id === 'z')
  console.log(z.length, 'slices,', z.coordinates.step, z.unit, 'apart')
  for (let index = 0; index < z.length; index++) {
    const { mean } = await measureScientificPlane(volume, {
      plane: { displayAxes: ['x', 'y'], fixedIndices: [{ axisId: 'z', index }] },
      statistics: { mean: true },
    })
    console.log(index, mean * slope + intercept, type)
  }
} finally {
  await file.close?.()
}`,
      expected:
        'With the three small test slices the code prints `3 slices, 2.5 mm apart`, then `0 -1024.5 HU`, `1 -920.5 HU` and `2 -820.5 HU`.',
      links: [
        {
          href: `${repository.replace('/blob/', '/tree/')}tests/fixtures/scientific-containers`,
          label: 'Test slices: slice-a.dcm, slice-b.dcm and slice-c.dcm',
        },
        {
          href: `${repository}docs/scientific-reader-registry.md`,
          label: 'Patient coordinates and whole-slide DICOM',
        },
      ],
    },
    {
      id: 'nifti',
      title: 'Read a NIfTI volume',
      text: 'Import `niftiReader` from `purejsimage/scientific/readers/nifti` and open the file in the same way. The dataset is `volume`, with the axes x, y and z, and `time` for a 4D file. Fix each axis that you do not show, as in the loop above. The reader applies the scale of the file, so there is no `storedValueTransform`. A `.nii` file is read in parts. A `.nii.gz` file is decompressed as a whole first.',
    },
    {
      id: 'browser',
      title: 'Read a file in the browser',
      text: 'Take `createScientificFileContext(file)` from `purejsimage/scientific/browser` in place of `createScientificPathContext(path)`. It takes a File, and the file stays on the device. For a series, pass the other files as `createScientificFileContext(first, { companions })`.',
      links: [{ href: '/scientific/', label: 'Open a DICOM file in the browser viewer' }],
    },
    {
      id: 'limits',
      title: 'Limits',
      text: 'The DICOM reader takes uncompressed, RLE, JPEG Baseline, JPEG Lossless, JPEG 2000 and HTJ2K images. Color frames need version 0.31.0 or newer. From that version on, pictures also use the window and the color palette of the file. The reader does not read JPEG-LS, JPEG with 12 bits or DICOMweb. It does not remove patient data from a file. Do not use the results for diagnosis.',
      links: [
        { href: '/scientific-formats/', label: 'Format support' },
        { href: '/api/#scientific', label: 'Scientific reader reference' },
      ],
    },
  ],
  related: [],
}

export const maps: Chapter = {
  id: 'maps',
  title: 'Satellite images and maps: GeoTIFF',
  summary:
    'Read a window of a GeoTIFF with its original values and map coordinates, in Node.js or a browser. For a file on a server, only the parts that the window needs are downloaded.',
  runtime: 'Node.js',
  sections: [
    {
      id: 'ndvi',
      title: 'Calculate NDVI for a field',
      text: 'NDVI compares near-infrared with red light and shows how green a field is. Install `purejsimage` and save the two sample bands below as red.tif and nir.tif. The formula runs on every pixel of the two files, which must cover the same place with the same pixels. If they do not, use `match` first.',
      code: `import { writeFile } from 'node:fs/promises'
import { openImage } from 'purejsimage'

const ndvi = openImage('nir.tif').calculate({
  formula: '(image - red) / (image + red)',
  with: { red: openImage('red.tif') },
})

// Pixels, counted from the top left corner of the image.
const field = ndvi.region({ x: 96, y: 192, width: 32, height: 32 })
const table = await field.statistics().table()
console.log('Mean NDVI', table.row(0).mean.toFixed(3))

const map = await ndvi.file({ format: 'tiff' })
await writeFile('ndvi.tif', map.bytes)`,
      expected:
        'The code prints `Mean NDVI 0.489`. The file ndvi.tif holds the NDVI of all 512 × 512 pixels with the map position of the input.',
      links: [
        { href: '/demo-data/app/vegetation/red.tif', label: 'Red band, Landsat 9, 2024' },
        { href: '/demo-data/app/vegetation/nir.tif', label: 'Near-infrared band, Landsat 9, 2024' },
        { href: '/docs/blocks/', label: 'All steps, such as match, mask and threshold' },
      ],
    },
    {
      id: 'window',
      title: 'Read the values of a window',
      text: 'Use the reader itself when you need the numbers and the map coordinates in your own code. It reads only the parts of the file that the window needs. This also works in 0.28.0.',
      code: `import { geoTiffReader } from 'purejsimage/geo/readers/geotiff'
import { createScientificPathContext } from 'purejsimage/scientific/node'

// Pixels, counted from the top left corner of the image.
const region = { x: 96, y: 192, width: 32, height: 32 }

async function readWindow(path) {
  const file = await geoTiffReader.open(await createScientificPathContext(path))
  try {
    const grid = await file.openDataset(file.datasets[0].id)
    const view = grid.createView({
      levelId: grid.descriptor.primaryLevelId,
      spatialDimensions: ['x', 'y'],
      nonSpatial: [],
      sourceBands: [0],
    })
    const values = new Float64Array(region.width * region.height)
    for await (const tile of view.readPixelRegion({ region })) {
      const left = tile.x - region.x
      const top = tile.y - region.y
      for (let y = 0; y < tile.height; y++)
        for (let x = 0; x < tile.width; x++)
          values[(top + y) * region.width + left + x] = tile.data[y * tile.rowStrideElements + x]
      tile.release()
    }
    return { values, geometry: view.level.geometry }
  } finally {
    await file.close?.()
  }
}

const red = await readWindow('red.tif')
const nir = await readWindow('nir.tif')

const [a, b, c, d, e, f] = red.geometry.pixelToWorld
const { x, y } = region
console.log('Corner at', a * x + b * y + c, d * x + e * y + f)

let sum = 0
for (let i = 0; i < red.values.length; i++)
  sum += (nir.values[i] - red.values[i]) / (nir.values[i] + red.values[i])
console.log('Mean NDVI', (sum / red.values.length).toFixed(3))`,
      expected:
        'The code prints `Corner at 646365 4171455`, in metres of EPSG:32610, and `Mean NDVI 0.489`.',
      links: [
        { href: '/demo-data/app/vegetation/red.tif', label: 'Red band, Landsat 9, 2024' },
        { href: '/demo-data/app/vegetation/nir.tif', label: 'Near-infrared band, Landsat 9, 2024' },
      ],
    },
    {
      id: 'coordinates',
      title: 'Read by map coordinates',
      text: 'Give `readWorldRegion()` the bounds in the coordinate system of the file, often metres. It reads every pixel that the bounds touch. Bounds outside the image fail, unless you pass `clamp: true`.',
      code: `import { geoTiffReader } from 'purejsimage/geo/readers/geotiff'
import { createScientificPathContext } from 'purejsimage/scientific/node'

const file = await geoTiffReader.open(await createScientificPathContext('red.tif'))
try {
  const grid = await file.openDataset(file.datasets[0].id)
  const { spatialReference, primaryLevelId, bands } = grid.descriptor
  console.log(spatialReference.authority, spatialReference.code, spatialReference.name)
  const view = grid.createView({
    levelId: primaryLevelId,
    spatialDimensions: ['x', 'y'],
    nonSpatial: [],
    sourceBands: [0],
  })
  const bounds = { minX: 646365, maxX: 647325, minY: 4170495, maxY: 4171455 }
  let count = 0
  let sum = 0
  for await (const tile of view.readWorldRegion({ bounds })) {
    for (let y = 0; y < tile.height; y++)
      for (let x = 0; x < tile.width; x++) {
        const value = tile.data[y * tile.rowStrideElements + x]
        if (value === bands[0].noData) continue
        sum += value
        count++
      }
    tile.release()
  }
  console.log(count, 'pixels, mean', (sum / count).toFixed(1))
} finally {
  await file.close?.()
}`,
      expected:
        'The code prints `EPSG 32610 WGS 84 / UTM zone 10N` and `1024 pixels, mean 1081.8`. These are stored numbers: surface reflectance times 10,000.',
      links: [
        {
          href: `${repository}docs/scientific-datasets.md#geographic-rasters`,
          label: 'Coordinate systems and pixel positions',
        },
      ],
    },
    {
      id: 'check',
      title: 'Check the bands first',
      text: 'Two bands must have the same `geometry` before you combine their pixels. Leave out pixels with the `noData` value of `descriptor.bands[0]`. If a band has `scale` and `offset`, the value is `sample * scale + offset`. NDVI does not change with a scale that both bands share, but it does change with an offset. For longitude and latitude, pass your own proj4 to `createProj4CompatibleTransformProvider` from `purejsimage/geo`.',
    },
    {
      id: 'remote',
      title: 'Read part of a file on a server',
      text: "Open the address with `HttpRangeSource.open(url)` from `purejsimage/sources/http-range` and pass `{ primary: { id: 'scene', source } }` to the reader. The server must support byte ranges. A page also needs its CORS permission. A Cloud Optimized GeoTIFF needs the fewest requests.",
      links: [
        {
          href: `${repository}docs/satellite-archives.md`,
          label: 'Find a Sentinel-2 scene with STAC and read a window',
        },
        {
          href: `${repository}docs/geo-optical.md`,
          label: 'NDVI, water, clouds and surface temperature from Sentinel-2 and Landsat',
        },
      ],
    },
    {
      id: 'formats',
      title: 'Other map formats',
      text: 'Other formats have a reader of their own under `purejsimage/geo/readers`, such as `netcdf`, `esri-ascii-grid`, `srtm-hgt`, `envi`, `sentinel2` and `landsat`. The view and the calls stay the same.',
      links: [
        {
          href: `${repository}docs/scientific-datasets.md#geographic-raster-compatibility`,
          label: 'Table of map formats',
        },
        {
          href: `${repository}docs/geo-terrain-grids.md`,
          label: 'Elevation grids',
        },
        { href: '/geo/', label: 'Open a map in the browser viewer' },
      ],
    },
  ],
  related: [],
}
