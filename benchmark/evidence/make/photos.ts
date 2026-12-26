// Photos for the catalog tasks. All of them are parts of pictures in this repository that are in the public domain or CC0.
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { run, type Tools } from './document.ts'

const root = resolve(import.meta.dirname, '../../..')
const sources = {
  geyser: 'benchmark/agent-tasks/inputs/geyser.jpg',
  bay: 'docs-astro/public/demo-data/app/satellite.tif',
  earth: 'benchmark/corpus/files/jp2/wikimedia-blue-marble-openjpeg-lossless.jp2',
  court: 'benchmark/corpus/files/jp2/loc-court-day-openjpeg-lossless.jp2',
  cells: 'docs-astro/public/demo-data/app/nuclei.tif',
} as const
export const photoCredits = `The photos are parts of these pictures, made smaller and saved again.

Geyser: Old Faithful, USGS Communications and Publishing, US public domain.
https://commons.wikimedia.org/wiki/File:Old_Faithful_(121394).jpg
Bay and valley from above: Landsat 7 image courtesy of the U.S. Geological Survey, public domain.
Earth: The Blue Marble, AS17-148-22727, NASA, public domain.
https://commons.wikimedia.org/wiki/File:The_Blue_Marble,_AS17-148-22727.png
Court day: Jack Delano, Rustburg, Virginia, 1941, Library of Congress, no known restrictions.
https://www.loc.gov/item/2017812242/
Cells: image set BBBC039v1, Caicedo et al. 2018, Broad Bioimage Benchmark Collection
[Ljosa et al., Nature Methods, 2012], CC0 1.0. https://bbbc.broadinstitute.org/BBBC039
`

type Source = keyof typeof sources
type Part = readonly [source: Source, x: number, y: number, width: number]
/**
 * Each photo is 4 to 3. The numbers are the left and top edge and the width in the source. Some show
 * a part of another one, so a photo that replaces one in a task must share nothing with it.
 */
export const photos = {
  'geyser-steam': ['geyser', 700, 100, 3000],
  'geyser-wide': ['geyser', 660, 0, 5333],
  boardwalk: ['geyser', 2300, 2600, 1780],
  visitors: ['geyser', 3700, 2850, 1100],
  cabins: ['geyser', 0, 1950, 1500],
  pines: ['geyser', 3500, 1600, 2000],
  clouds: ['geyser', 3600, 100, 2300],
  meadow: ['geyser', 1100, 2300, 1500],
  estuary: ['bay', 150, 100, 1250],
  delta: ['bay', 1500, 150, 1100],
  salt: ['bay', 850, 2100, 900],
  city: ['bay', 1200, 2700, 1100],
  hills: ['bay', 1500, 700, 900],
  fields: ['bay', 2900, 250, 1000],
  ridge: ['bay', 1900, 2600, 1300],
  forest: ['bay', 500, 3150, 1100],
  coast: ['bay', 80, 2000, 1000],
  valley: ['bay', 2600, 1200, 1100],
  earth: ['earth', 480, 860, 1000],
  africa: ['earth', 720, 940, 520],
  court: ['court', 60, 70, 900],
  papers: ['court', 340, 500, 380],
  suburbs: ['bay', 1000, 1300, 900],
  summit: ['bay', 2400, 2900, 900],
  marsh: ['bay', 2100, 60, 800],
  grove: ['geyser', 2600, 1500, 1200],
  cells: ['cells', 0, 0, 690],
  colony: ['cells', 330, 200, 300],
} as const satisfies Record<string, Part>
export type PhotoName = keyof typeof photos
export const photoSize = { width: 960, height: 720 } as const

/** A small part of a photo that is covered with another part of the same photo. All numbers are pixels. */
interface Edit {
  readonly photo: PhotoName
  readonly part: {
    readonly left: number
    readonly top: number
    readonly width: number
    readonly height: number
  }
  readonly from: { readonly left: number; readonly top: number }
}
export const edits = {
  /** The two hikers on the upper path are gone. */
  'boardwalk-empty': {
    photo: 'boardwalk',
    part: { left: 138, top: 196, width: 132, height: 134 },
    from: { left: 300, top: 196 },
  },
  /** One of the three portraits is gone from the wall. */
  'court-two-portraits': {
    photo: 'court',
    part: { left: 372, top: 34, width: 136, height: 178 },
    from: { left: 96, top: 34 },
  },
} as const satisfies Record<string, Edit>
export type EditName = keyof typeof edits

/** Writes every photo as a PNG file without loss and gives the folder. */
export async function writePhotos({ python, scratch }: Tools) {
  const folder = join(scratch, 'photos')
  mkdirSync(folder, { recursive: true })
  const decoded = new Map<Source, string>()
  for (const [name, path] of Object.entries(sources)) {
    const target = join(folder, `source-${name}.png`)
    const file = join(root, path)
    // sharp has no JPEG 2000.
    if (path.endsWith('.jp2'))
      run(python, [
        '-I',
        '-c',
        'import sys\nfrom PIL import Image\nImage.open(sys.argv[1]).save(sys.argv[2])',
        file,
        target,
      ])
    else if (name === 'cells')
      await sharp(file).normalise().toColourspace('srgb').png().toFile(target)
    else await sharp(file, { page: 0 }).removeAlpha().png({ compressionLevel: 1 }).toFile(target)
    decoded.set(name as Source, target)
  }
  for (const [name, [source, left, top, width]] of Object.entries(photos))
    await sharp(decoded.get(source))
      .extract({ left, top, width, height: Math.floor((width * 3) / 4) })
      .resize(photoSize.width, photoSize.height)
      .toColourspace('srgb')
      .png({ compressionLevel: 4 })
      .toFile(join(folder, `${name}.png`))
  for (const [name, { photo, part, from }] of Object.entries(edits)) {
    const { width, height } = part
    // Soft edges, so that the change does not look like a pasted square.
    const soft = `<svg width="${width}" height="${height}"><filter id="f"><feGaussianBlur stdDeviation="4"/></filter><rect x="9" y="9" width="${width - 18}" height="${height - 18}" fill="#fff" filter="url(#f)"/></svg>`
    const patch = await sharp(join(folder, `${photo}.png`))
      .extract({ ...from, width, height })
      .removeAlpha()
      .joinChannel(await sharp(Buffer.from(soft)).extractChannel(3).raw().toBuffer(), {
        raw: { width, height, channels: 1 },
      })
      .png()
      .toBuffer()
    await sharp(join(folder, `${photo}.png`))
      .composite([{ input: patch, left: part.left, top: part.top }])
      .removeAlpha()
      .png({ compressionLevel: 4 })
      .toFile(join(folder, `${name}.png`))
  }
  return folder
}
