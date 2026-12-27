import { readFileSync } from 'node:fs'
import { scientificFixtureDefinitions } from '../../benchmark/scientific-readers/catalog.ts'
import { generatedScientificFixtures } from '../../benchmark/scientific-readers/generated-fixtures.ts'
import { scientificReaderWorkloads } from '../../benchmark/scientific-readers/workloads.ts'
import { encodeFits } from '../../src/scientific/formats/fits-writer.ts'
import type { ScientificOpenContext } from '../../src/scientific/reader.ts'
import { MemorySource } from '../../src/source.ts'
import { heifSequence } from '../fixtures/heif-sequence.ts'
import { Image } from '../image-library.ts'
import { makePsd } from './make-psd.ts'

export function resources(
  files: readonly { name: string; bytes: Uint8Array }[],
): ScientificOpenContext {
  const entries = files.map(({ name, bytes }) => ({
    name,
    id: name,
    source: new MemorySource(bytes),
  }))
  const primary = entries[0]
  if (!primary) throw Error('No primary resource')
  return {
    primary,
    companions: {
      async resolve(request) {
        const name = request.kind === 'relative-name' ? request.name : request.relativeName
        return entries.find((entry) => entry.name === name)
      },
    },
  }
}

export const single = (name: string, bytes: Uint8Array) => resources([{ name, bytes }])

// Two grey patches, aligned with JPEG blocks. Black and white also survive RGBE encoding.
export async function photo(format: string) {
  if (format === 'jp2') return readFileSync('tests/fixtures/jpeg2000/terminal-ff.jp2')
  if (format === 'heif') return heifSequence()
  const data = Uint8Array.from({ length: 16 * (format === 'ico' ? 16 : 8) * 3 }, (_, i) =>
    i % 48 < 24 ? 0 : 255,
  )
  const raw = Image.fromRaw(data, { width: 16, height: format === 'ico' ? 16 : 8, format: 'rgb8' })
  switch (format) {
    case 'jpeg':
      return raw.jpeg({ quality: 100 }).toBuffer()
    case 'png':
      return raw.png().toBuffer()
    case 'jpegxl':
      return raw.jpegxl({ mode: 'lossless' }).toBuffer()
    case 'webp':
      return raw.webp({ lossless: true }).toBuffer()
    case 'gif':
      return raw.gif().toBuffer()
    case 'avif':
      return raw.avif({ lossless: true }).toBuffer()
    case 'hdr':
      return raw.hdr().toBuffer()
    case 'bmp':
      return raw.bmp().toBuffer()
    case 'ico':
      return raw.ico({ sizes: [16] }).toBuffer()
    case 'tiff':
      return raw.tiff().toBuffer()
    case 'netpbm':
      return raw.pam().toBuffer()
    case 'qoi':
      return raw.qoi().toBuffer()
    case 'tga':
      return raw.tga().toBuffer()
    case 'psd':
      return makePsd({
        width: 16,
        height: 8,
        planes: [0, 1, 2].map((c) => data.filter((_, i) => i % 3 === c)),
      })
    default:
      throw Error(`Missing photo builder for ${format}`)
  }
}

// Same single-tile TIFF layout as the small Aperio graph in tiff.test.ts.
function aperio() {
  const description = new TextEncoder().encode(
    'Aperio Image Library v12.4.0|AppMag = 40|MPP = 0.25\0',
  )
  const data = new Uint8Array(256 + 16)
  const view = new DataView(data.buffer)
  data.set([73, 73, 42, 0, 8, 0, 0, 0, 11, 0])
  const tags = [
    [256, 4],
    [257, 4],
    [258, 8],
    [259, 1],
    [262, 1],
    [270, 160],
    [277, 1],
    [322, 4],
    [323, 4],
    [324, 256],
    [325, 16],
  ] as const
  for (const [i, [tag, value]] of tags.entries()) {
    const p = 10 + 12 * i
    view.setUint16(p, tag, true)
    view.setUint16(p + 2, tag === 270 ? 2 : 4, true)
    view.setUint32(p + 4, tag === 270 ? description.length : 1, true)
    view.setUint32(p + 8, value, true)
  }
  data.set(description, 160)
  for (let i = 0; i < 16; i++) data[256 + i] = i + 1
  return data
}

// Use the benchmark's small selections and companion names, never its disk cache or corpus fallback.
export async function scientificInput(id: string) {
  if (['jpeg', 'png', 'webp', 'bmp', 'jp2', 'tiff'].includes(id))
    return single(`sample.${id}`, await photo(id))
  if (id === 'envi') return envi()
  if (id === 'fits')
    return single(
      'sample.fits',
      await encodeFits({ dimensions: [3, 2], values: Int16Array.of(1, 2, 3, 4, 5, 6) }),
    )
  if (id === 'aperio-svs') return single('sample.svs', aperio())
  if (id === 'ncem-emd')
    return single(
      'simulation.emd',
      readFileSync('tests/fixtures/scientific-containers/simulation.emd'),
    )
  const definition = scientificFixtureDefinitions.find((f) => f.id === workload(id).fixtureId)
  if (!definition) throw Error(`Missing fixture for ${id}`)
  if (definition.generatedKey) {
    const build = generatedScientificFixtures[definition.generatedKey]
    if (!build) throw Error(`Missing builder for ${id}`)
    return resources(build().resources)
  }
  return resources(
    (definition.realResources ?? []).map(({ name, relativePath }) => {
      if (!relativePath.startsWith('tests/fixtures/'))
        throw Error(`Expected a checked-in fixture for ${id}`)
      return { name, bytes: readFileSync(relativePath) }
    }),
  )
}

export function workload(id: string) {
  const entry = scientificReaderWorkloads.find((w) => w.readerId === `purejsimage/${id}`)
  if (!entry) throw Error(`No small workload for ${id}`)
  return entry
}

// First component of adjacent pixels at the workload origin. Values come from the fixture
// builders, scientific-containers/README.md and the independent surface and astronomy oracles.
// JPEG 2000 uses the OpenJPEG test's LCG with seed 4 (jpeg2000-hardening.test.ts).
let seed = 4
const jp2 = Array.from({ length: 2 }, () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return 64 + (seed >>> 25)
})
export const photoPixels: Readonly<Record<string, readonly number[]>> = {
  jpeg: [0, 255],
  jpegxl: [0, 255],
  jp2,
  png: [0, 255],
  gif: [0, 255],
  webp: [0, 255],
  avif: [0, 255],
  bmp: [0, 255],
  hdr: [0, 1.00390625],
  ico: [0, 255],
  netpbm: [0, 255],
  qoi: [0, 255],
  tga: [0, 255],
  psd: [0, 255],
  tiff: [0, 255],
  heif: [0, 0],
}
export const scientificPixels: Readonly<Record<string, readonly number[]>> = {
  gsf: [1, 2],
  'nanonis-sxm': [-2.1861611188001007e-8, -2.1861611188001007e-8],
  'igor-binary-wave': [-8.318572213283915e-7, -8.319218522956362e-7],
  'digital-surf': [418.8810366748985, 451.24627585728376],
  x3p: [0.486219120804151, 0.00346341436648013],
  envi: [1, 3],
  fits: [1, 2],
  asdf: [1.25, 1.5],
  xisf: [75, 76],
  'astro-zarr': [8, 9.5],
  mrc: [10, 20],
  cbf: [1, 3],
  png: [0, 255],
  jpeg: [0, 255],
  webp: [0, 255],
  bmp: [0, 255],
  jp2,
  tiff: [0, 255],
  'ome-tiff': [1, 2],
  'ome-zarr': [1, 2],
  'aperio-svs': [1, 2],
  'digital-micrograph': [1, 2],
  'tia-ser': [513, 514],
  'tia-emi': [1, 2],
  'ncem-emd': [0, 1],
  'velox-emd': [0, 1],
  rpl: [1, 3],
  emsa: [1, 2],
  nrrd: [1, 2],
  'meta-image': [1, 2],
  nifti: [7, 15],
  dicom: [132, 133],
  hdf5: [0, 1],
  npz: [0, 1],
  ims: [0, 1],
  lif: [1, 2],
  nd2: [1, 2],
  czi: [1, 2],
  netcdf4: [0, 1],
  nexus: [0, 1],
  ndpi: [128, 128],
  bdv: [0, 1],
  mat: [1, 2],
  delmic: [0, 12],
  tofwerk: [1121.25, 1122.25],
  hspy: [0, 1],
  zspy: [0, 1],
  imzml: [101, 102],
  'nanonis-3ds': [4, 5],
  lsm: [1115, 1116],
  scn: [1, 4],
  pds4: [111, -32768],
  eiger: [211, 212],
  flir: [17011, 17012],
  edf: [1, 2],
  smv: [1, 256],
  sdt: [115, 215],
  scanimage: [-1115, -1116],
  h5oina: [40, 41],
  'philips-tiff': [25, 0],
  mgh: [911, 912],
  spe: [21, 22],
  ptu: [6, 8],
  'odim-h5': [10, 12],
  mat5: [106, 107],
  sif: [21, 22],
  afni: [111, 112],
  minc2: [144, 218],
  chgcar: [-1, 0],
  xsf: [1, 2],
  opendx: [-3, 7],
  vti: [18, 19],
  'par-rec': [1161, 1162],
  ebsp: [201, 202],
  gwy: [1, -2],
  nanoscope: [7, -8],
  'micro-manager': [0, 1],
  segy: [111, 112],
  n5: [107, 108],
  neuroglancer: [1107, 1108],
  dv: [1110, 1111],
  evt3: [3, 2],
  pds3: [111, 112],
  grib2: [271.5, 272],
  vicar: [111, 112],
  dsn6: [-10, -9.5],
  nid: [4, 5],
  jpk: [1, 7],
  zarr: [107, 108],
  metropro: [100, 101],
  dng: [1177, 1194],
  exr: [0, 0.1300048828125],
  mar345: [100000, 10],
  sfrm: [-5, 33],
  isis3: [111, 112],
  'nexrad-level2': [1, 60],
  oir: [1110, 1111],
  eer: [1, 1],
  sentinel1: [6, 7],
  ventana: [13, 18],
  mirax: [40, 180],
  wdf: [1, 2],
  empad: [500000.25, 500001.25],
  'gaussian-cube': [-12, -4],
  edax: [1, 11],
  'mla-xpoints': [9, 17],
  bcf: [1, 2],
  npy: [1, 2],
  blockfile: [1, 2],
  mib: [3, 4],
  'ebsd-text': [0.1, 0.4],
  'jobin-yvon': [9, 5],
  trivista: [1, 2],
  spx: [0, 4294967297],
  elid: [1, 130],
  semper: [-2, 0],
  tvips: [0, 0],
  'hamamatsu-img': [0, 0],
  kcd: [0, 0, 65537],
  'ge-detector': [0, 0],
  fit2d: [0, -1.25],
  'fit2d-mask': [1, 0],
  mpa: [4, 6],
  'panta-rhei': [0, 1],
  al3d: [0, 0],
  bcrf: [0, 1250],
  frt: [0, 5],
  mdt: [-0.25, 0.5],
  mi: [0, -10],
  opd: [0.5, 1.5],
  plu: [0, 0],
  plux: [0, 1],
  vk: [8589934592, 0],
  sdf: [-0.5, 0.5],
  minc1: [4, 5],
  arina: [12, 13],
  grib1: [0.3, Number.NaN],
  datx: [-1, 2],
  lext: [0, 0.5],
  opdx: [-0.5, 0],
}

export function envi() {
  return resources([
    {
      name: 'scene.hdr',
      bytes: new TextEncoder().encode(`ENVI
samples = 2
lines = 2
bands = 2
file type = ENVI Standard
data type = 1
interleave = bip
byte order = 0
map info = { Geographic Lat/Lon, 1, 1, -70, 45, 0.5, 0.25, WGS-84, units=Degrees }
`),
    },
    { name: 'scene.bin', bytes: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8) },
  ])
}
