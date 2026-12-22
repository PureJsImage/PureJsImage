// The examples of the site: their files, their programs and their credits. Blocks are named here.
import type { Credit } from './facts.ts'
import { fromJson, type Pixel, type Program, type Values } from './program.ts'
import type { LocalFile, Place } from './protocol.ts'

export interface Sample {
  readonly title: string
  readonly steps?: readonly Values[]
  readonly open?: Values
  readonly recipe?: Values
  /** Show the output panel first. */
  readonly output?: true
  readonly points?: readonly Pixel[]
  readonly credit: Credit
  /** A header came without its data. */
  readonly incomplete?: boolean
  /** Several files that belong to different images. */
  readonly folder?: boolean
  place(signal: AbortSignal): Promise<Place>
}

const site = '/demo-data'

/** The bytes are ours, so a changed file is a mistake and never a surprise for the reader. */
async function fetched(path: string, signal: AbortSignal, name = path.replace(/^.*\//u, '')) {
  const response = await fetch(path, { credentials: 'omit', signal })
  if (!response.ok)
    throw new Error(`The example could not be loaded (HTTP ${response.status}). Try again.`)
  return { name, input: new File([await response.arrayBuffer()], name) }
}

const placeOf = (files: readonly LocalFile[], inputs: readonly LocalFile[] = []): Place => ({
  files,
  primary: files[0]?.name ?? '',
  inputs,
})
const one = (path: string, name?: string) => async (signal: AbortSignal) =>
  placeOf([await fetched(path, signal, name)])

const byLicence: Readonly<Record<string, readonly [string, string]>> = {
  cc0: ['CC0', 'https://creativecommons.org/publicdomain/zero/1.0/'],
  by: ['CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'],
}
const cc0 = byLicence.cc0 ?? ['', '']
const by = byLicence.by ?? ['', '']

const apple = (signal: AbortSignal, folder = '') =>
  Promise.all([
    fetched(`${site}/scientific/apple/square.hdr`, signal, `${folder}square.hdr`),
    fetched(`${site}/scientific/apple/square.bin`, signal, `${folder}square.bin`),
  ])

async function dendrites(signal: AbortSignal) {
  const { fetchExample } = await import('../measurements/fetch-stack.ts')
  const { openDendrites } = await import('../measurements/open-dendrites.ts')
  const input = await openDendrites(await fetchExample('leica', signal), signal)
  return { name: input.name, input }
}

const credits = {
  hela: [
    'Height map by ',
    ['Florina Marxer et al.', 'https://doi.org/10.5281/zenodo.15789575'],
    ', ',
    by,
    '. ',
    ['Source file', `${site}/scientific/hela/hela-z.gsf`],
  ],
  apple: [
    'Spectrum by ',
    ['Maciej Jurewicz et al.', 'https://doi.org/10.5281/zenodo.20719557'],
    ', ',
    by,
    '. ',
    ['Header', `${site}/scientific/apple/square.hdr`],
    ' and ',
    ['data', `${site}/scientific/apple/square.bin`],
  ],
  leica: [
    'Dendrites © ',
    ['Peter Zentis, University of Cologne', 'https://doi.org/10.5281/zenodo.6606445'],
    ', ',
    by,
    '. One stack, taken out of the published file.',
  ],
} as const satisfies Record<string, Credit>

export const samples: Readonly<Record<string, Sample>> = {
  galaxy: {
    title: 'Find the bright cores of two galaxies',
    steps: [
      { blur: { sigma: 1 } },
      { threshold: { above: 200 } },
      { objects: {} },
      { keep: { area: { min: 20 } } },
      { outline: {} },
    ],
    place: one('/assets/readme/hubble-galaxy.jpg', 'galaxy.jpg'),
    credit: [
      'Whirlpool Galaxy by NASA, ESA, S. Beckwith (STScI) and the Hubble Heritage Team (STScI/AURA), ',
      by,
      '. Cropped, resized and colored from ',
      ['the observations', 'https://archive.stsci.edu/prepds/m51/'],
      '.',
    ],
  },
  screenshot: {
    title: 'Fit a screenshot into the limits of an AI model',
    recipe: { accept: ['png', 'jpeg', 'webp'], width: 1568, height: 1568, maxBytes: 250_000 },
    output: true,
    place: one(`${site}/app/screenshot.png`),
    credit: [
      'A screenshot of this site, 2,400 × 1,510 pixels. Use the limits that your model states.',
    ],
  },
  heights: {
    title: 'Measure a height map in nanometres',
    steps: [
      { region: { x: 0, y: 45, width: 300, height: 235 } },
      { subtractBackground: { surface: 3 }, name: 'heights' },
      { blur: { sigma: 1 } },
      { threshold: { above: { deviations: 3 } } },
      { objects: { measure: 'heights' } },
      { keep: { area: { min: 60 } }, name: 'raised' },
      { outline: {} },
    ],
    points: [
      { x: 144, y: 81 },
      { x: 81, y: 144 },
    ],
    place: one(`${site}/scientific/hela/hela-z.gsf`),
    credit: credits.hela,
  },
  nuclei: {
    title: 'Count nuclei beside labels made by hand',
    steps: [
      { subtractBackground: { size: 128 } },
      { threshold: { above: 'li' } },
      { fillHoles: {} },
      { split: {} },
      { objects: {} },
      { keep: { area: { min: 50 } }, name: 'nuclei' },
      { compare: { with: { open: { file: 'labels', kind: 'labels' } } } },
    ],
    async place(signal) {
      const image = await fetched(`${site}/app/nuclei.tif`, signal)
      return placeOf([image], [await fetched(`${site}/app/nuclei-labels.tif`, signal, 'labels')])
    },
    credit: [
      'Image set ',
      ['BBBC039v1', 'https://bbbc.broadinstitute.org/BBBC039'],
      ' by Caicedo et al. 2018, from the Broad Bioimage Benchmark Collection (Ljosa et al., Nature Methods, 2012), ',
      cc0,
      '. ',
      ['Changes', `${site}/app/SOURCES.md`],
    ],
  },
  satellite: {
    title: 'Find what is greener than red in a satellite image',
    steps: [
      { component: { index: 1 } },
      {
        calculate: {
          formula: 'image - red',
          with: { red: { steps: [{ component: { index: 0 } }] } },
        },
      },
      { blur: { sigma: 3 } },
      { threshold: { above: 8 } },
      { outline: { width: 5, color: '#ffd400', fill: 0.3 } },
    ],
    place: async () => ({
      files: [],
      primary: 'satellite.tif',
      address: new URL(`${site}/app/satellite.tif`, location.origin).href,
      inputs: [],
    }),
    credit: [
      'San Francisco Bay and the Central Valley, Landsat 7, 29 June 2002. Image courtesy of the ',
      [
        'U.S. Geological Survey',
        'https://www.usgs.gov/faqs/are-landsat-data-cloud-still-considered-be-within-public-domain',
      ],
      ', public domain. The page reads only the parts on the screen.',
    ],
  },
  vegetation: {
    title: 'Compare vegetation on two dates',
    steps: [
      {
        calculate: {
          formula: '(nir - red) / (nir + red) - (nir2002 - red2002) / (nir2002 + red2002)',
          with: {
            nir: 'source',
            red: { open: { file: 'red' } },
            nir2002: { open: { file: 'nir2002' } },
            red2002: { open: { file: 'red2002' } },
          },
        },
      },
    ],
    recipe: { palette: 'viridis', range: [-0.8, 0.8] },
    async place(signal) {
      const [nir, ...others] = await Promise.all(
        ['nir', 'red', 'nir2002', 'red2002'].map((name) =>
          fetched(`${site}/app/vegetation/${name}.tif`, signal, name === 'nir' ? 'nir.tif' : name),
        ),
      )
      return placeOf(nir ? [nir] : [], others)
    },
    credit: [
      'Landsat 9 of 25 June 2024 and Landsat 7 of 29 June 2002, surface reflectance. Images courtesy of the ',
      [
        'U.S. Geological Survey',
        'https://www.usgs.gov/faqs/are-landsat-data-cloud-still-considered-be-within-public-domain',
      ],
      ', public domain. ',
      ['Changes', `${site}/app/SOURCES.md`],
    ],
  },
  photo: {
    title: 'Old Faithful',
    place: one(`${site}/old-faithful.jpg`),
    credit: [
      'Photo by the ',
      [
        'U.S. Geological Survey',
        'https://commons.wikimedia.org/wiki/File:Old_Faithful_(121394).jpg',
      ],
      ', public domain in the United States. Resized and encoded again. ',
      ['How', `${site}/old-faithful.md`],
    ],
  },
  hela: {
    title: 'Height map of a cell',
    points: [
      { x: 144, y: 81 },
      { x: 81, y: 144 },
    ],
    place: one(`${site}/scientific/hela/hela-z.gsf`),
    credit: credits.hela,
  },
  apple: {
    title: 'Apple spectrum',
    open: { at: { channel: 78 } },
    points: [{ x: 8, y: 12 }],
    place: async (signal) => placeOf(await apple(signal)),
    credit: credits.apple,
  },
  header: {
    title: 'A header without its data',
    incomplete: true,
    place: one(`${site}/scientific/apple/square.hdr`),
    credit: credits.apple,
  },
  leica: {
    title: 'Dendrite stack',
    place: async (signal) => placeOf([await dendrites(signal)]),
    credit: credits.leica,
  },
  animation: {
    title: 'JPEG XL animation',
    place: one(`${site}/jpegxl-animation.jxl`),
    credit: ['Three frames made with PureJsImage. ', ['Read about JPEG XL', '/jpeg-xl/']],
  },
  collection: {
    title: 'A mixed folder',
    folder: true,
    async place(signal) {
      const [photo, hela, pair, stack] = await Promise.all([
        fetched(`${site}/old-faithful.jpg`, signal),
        fetched(`${site}/scientific/hela/hela-z.gsf`, signal),
        apple(signal, 'apple/'),
        dendrites(signal),
      ])
      const [header] = pair
      const alone = { name: 'missing/square.hdr', input: header.input }
      return placeOf([photo, hela, ...pair, alone, stack])
    },
    credit: [
      'Photo: U.S. Geological Survey, public domain. Height map: Florina Marxer et al. Spectrum: Maciej Jurewicz et al. Stack: © Peter Zentis, University of Cologne. The last three under ',
      by,
      '. ',
      ['All sources', '/demo-data/scientific/'],
    ],
  },
  // The picture that the examples of the docs use.
  docs: {
    title: 'Sample of the docs',
    place: one('/assets/readme/whole-slide-viewer.jpg', 'photo.jpg'),
    credit: ['A screenshot of ', ['the slide viewer of this site', '/wsi/'], '.'],
  },
  // The picture that old links of the resize page use.
  landscape: {
    title: 'Landscape',
    place: one('/fixtures/exif/orientation-1.jpg', 'landscape.jpg'),
    credit: [
      'Landscape from the ',
      ['EXIF orientation test files', '/exif-orientation-test/'],
      '.',
    ],
  },
}

export const programOfSample = ({ steps = [], open = {} }: Sample): Program =>
  fromJson({ steps, open })
