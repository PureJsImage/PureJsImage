import { expect, it } from 'vitest'
import { blocksEngine, type Json, type Request } from './support/programs/engine.ts'
import { type Counted, counted, largeFile, png, sceneRaster } from './support/programs/files.ts'

// Files of 16 megapixels that are made while they are read. The tests count reads, never seconds.
const side = 4096
const unsigned = sceneRaster('uint16', side, side)
const signed = sceneRaster('int16', side, side)
const wide = sceneRaster('uint8', 16_384, 320)

interface LargeFile {
  readonly name: string
  readonly make: () => Counted
  readonly open?: Json
  /** Allowed for one pass over complete rows, and for a small part of the image. */
  readonly rows: Allowed
  readonly rowsOnBlocks?: Allowed
  readonly part: Allowed
  /** A row in image-programs-evidence.md. The counts must be too high until it is fixed. */
  readonly defect?: number
}
interface Allowed {
  readonly reads: number
  /** Bytes read, as a share of the file. */
  readonly share: number
  readonly starts?: number
}

const files: readonly LargeFile[] = [
  {
    name: 'rows.fits',
    make: () => largeFile(signed, 'fits'),
    rows: { reads: 280, share: 0.4 },
    part: { reads: 100, share: 0.3 },
    defect: 5,
  },
  {
    name: 'rows.npy',
    make: () => largeFile(unsigned, 'npy'),
    open: { axes: ['axis1', 'axis0'] },
    rows: { reads: 280, share: 0.4 },
    part: { reads: 100, share: 0.3 },
    defect: 5,
  },
  {
    name: 'one-strip.tif',
    make: () => largeFile(unsigned, 'one strip'),
    rows: { reads: 280, share: 0.4 },
    part: { reads: 100, share: 0.3 },
    defect: 6,
  },
  {
    name: 'tiles.tif',
    make: () => largeFile(unsigned, 'tiles'),
    // 80 tiles, and a few reads of the header.
    rows: { reads: 90, share: 0.33 },
    // The region starts inside a stored tile, and this engine reads such tiles twice.
    rowsOnBlocks: { reads: 140, share: 0.51 },
    part: { reads: 34, share: 0.12 },
  },
  {
    name: 'long-rows.png',
    make: () => {
      const { bytes, pixels } = png(wide, 8192)
      return counted(bytes, pixels)
    },
    // Two reads at the start look at the header. The third is the only decode.
    rows: { reads: 1100, share: 1.1, starts: 3 },
    part: { reads: 1100, share: 1.1, starts: 3 },
  },
]

const engines = [blocksEngine()]
const band = { x: 0, y: 1000, width: side, height: 1024 }
const box = { x: 1000, y: 180, width: 1024, height: 140 }
const steps = {
  rows: [{ region: band }, { statistics: {} }],
  part: [
    { region: box },
    { blur: { sigma: 3 } },
    { threshold: { above: 100 } },
    { objects: { connectivity: 4 } },
  ],
} as const

for (const engine of engines)
  for (const { name, make, open = {}, defect, rowsOnBlocks, ...allowed } of files)
    it.each(['rows', 'part'] as const)(`${engine.name}: reads ${name} once, %s`, async (area) => {
      const source = make()
      const own = area === 'rows' && engine.rules === 'blocks' ? rowsOnBlocks : undefined
      const { reads, share, starts } = own ?? allowed[area]
      source.most = { reads, bytes: share * source.size }
      // The PNG has fewer rows, so its first case reads the whole image.
      const used = name === 'long-rows.png' && area === 'rows' ? steps.rows.slice(1) : steps[area]
      const request: Request = { open, steps: used, want: 'table' }
      const run = engine.run({ name, data: source }, [request])
      if (defect !== undefined) {
        // Reading stops with an error as soon as it goes over the limit.
        await run.catch(() => {})
        const wasteful = source.reads > reads || source.bytes > share * source.size
        expect(wasteful, `Defect ${defect} is fixed. Remove it from this list.`).toBe(true)
        return
      }
      const { answers } = await run
      expect(answers[0]?.result).toMatchObject({ kind: 'table' })
      if (starts !== undefined) expect(source.starts).toBeLessThanOrEqual(starts)
    })
