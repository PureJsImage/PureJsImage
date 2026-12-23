import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { makePsd } from '../support/make-psd.ts'
import { pdf } from './pdf.ts'

const size = 80
const noise = Uint8Array.from(
  { length: size * size },
  (_, i) => ((i * 97) ^ Math.floor((i * i) / 2347)) & 255,
)
const planes = [noise, noise, noise]
const psd = makePsd({
  width: size,
  height: size,
  planes,
  layers: [
    {
      name: 'White',
      width: size,
      height: size,
      channels: [0, 1, 2].map((i) => [i, new Uint8Array(size * size).fill(255)] as const),
    },
  ],
})
const scan = pdf(undefined, undefined, '/Rotate 90')
const jpg = () =>
  sharp(noise, { raw: { width: size, height: size, channels: 1 } })
    .jpeg()
    .toBuffer()
const exr = readFileSync('tests/fixtures/exr/rgb.exr')
const dng = readFileSync('tests/fixtures/dng/sensor.dng')
const tiny = 'This fixture has too few pixels for unique corners.'
const measured = 'The numbers have their own scale. The PNG holds the display values.'
export const rows = [
  { name: 'JPEG', address: async () => ({ file: await jpg() }) },
  { name: 'PDF page', address: () => ({ file: scan, page: 1 }), unclear: tiny },
  { name: 'PDF figure', address: () => ({ file: scan, dataset: 0 }), unclear: tiny },
  { name: 'PSD picture', address: () => ({ file: psd }) },
  {
    name: 'PSD layer',
    address: () => ({ file: psd, dataset: 1 }),
    unclear: 'A white layer has no corners.',
  },
  { name: 'OpenEXR', address: () => ({ file: exr }), unclear: tiny },
  {
    name: 'OpenEXR channel',
    address: () => ({ file: exr, channel: 'R' }),
    unclear: tiny,
    values: measured,
  },
  {
    name: 'HTJ2K',
    address: () => ({ file: readFileSync('tests/fixtures/htj2k/tiles.jhc') }),
    unclear: tiny,
  },
  {
    name: 'GeoTIFF',
    address: () => ({ file: readFileSync('tests/fixtures/cog/classic-deflate-rgb-nodata.tif') }),
    unclear: tiny,
  },
  {
    name: 'DICOM',
    address: () => ({ file: readFileSync('tests/fixtures/dicom/synthetic-explicit-le.dcm') }),
    unclear: tiny,
    values: measured,
  },
  { name: 'DNG', address: () => ({ file: dng }), unclear: tiny },
  {
    name: 'DNG sensor',
    address: () => ({ file: dng, dataset: 0 }),
    unclear: tiny,
    values: measured,
  },
]
