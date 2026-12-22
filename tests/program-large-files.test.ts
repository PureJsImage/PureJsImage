import { expect, it } from 'vitest'
import { blocksEngine, type Json, type Request } from './support/programs/engine.ts'
import { type Counted, counted, largeFile, png, sceneRaster } from './support/programs/files.ts'

// Files of 16 megapixels that are made while they are read. The tests count reads, never seconds.
const side = 4096
const unsigned = sceneRaster('uint16', side, side)
const signed = sceneRaster('int16', side, side)
const wide = sceneRaster('uint8', 16_384, 512)

interface LargeFile {
  readonly name: string
  readonly make: () => Counted
  readonly open?: Json
  /** Allowed for one pass over the whole image, and for a small part of it. */
  readonly whole: Allowed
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
    whole: { reads: 1100, share: 1.5 },
    part: { reads: 100, share: 0.3 },
    defect: 5,
  },
  {
    name: 'rows.npy',
    make: () => largeFile(unsigned, 'npy'),
    open: { axes: ['axis1', 'axis0'] },
    whole: { reads: 1100, share: 1.5 },
    part: { reads: 100, share: 0.3 },
    defect: 5,
  },
  {
    name: 'one-strip.tif',
    make: () => largeFile(unsigned, 'one strip'),
    whole: { reads: 1100, share: 1.5 },
    part: { reads: 100, share: 0.3 },
    defect: 6,
  },
  {
    name: 'tiles.tif',
    make: () => largeFile(unsigned, 'tiles'),
    // 256 tiles, and a few reads of the header.
    whole: { reads: 270, share: 1.01 },
    part: { reads: 34, share: 0.12 },
  },
  {
    name: 'long-rows.png',
    make: () => {
      const { bytes, pixels } = png(wide, 8192)
      return counted(bytes, pixels)
    },
    // Two reads at the start look at the header. The third is the only decode.
    whole: { reads: 1100, share: 1.1, starts: 3 },
    part: { reads: 1100, share: 1.1, starts: 3 },
  },
]

const engine = blocksEngine()
const box = { x: 1000, y: 180, width: 1024, height: 300 }
const steps = {
  whole: [{ statistics: {} }],
  part: [
    { region: box },
    { blur: { sigma: 3 } },
    { threshold: { above: 100 } },
    { objects: { connectivity: 4 } },
  ],
} as const

for (const { name, make, open = {}, defect, ...allowed } of files)
  it.each(['whole', 'part'] as const)(
    `${engine.name}: reads ${name} without waste, %s`,
    async (area) => {
      const source = make()
      const { reads, share, starts } = allowed[area]
      source.most = { reads, bytes: share * source.size }
      const request: Request = { open, steps: steps[area], want: 'table' }
      const run = engine.run({ name, data: source }, [request])
      if (defect !== undefined) {
        await expect(run, `Defect ${defect} is fixed. Remove it from this list.`).rejects.toThrow(
          'This test allows',
        )
        return
      }
      const { answers } = await run
      expect(answers[0]?.result).toMatchObject({ kind: 'table' })
      if (starts !== undefined) expect(source.starts).toBeLessThanOrEqual(starts)
    },
  )
