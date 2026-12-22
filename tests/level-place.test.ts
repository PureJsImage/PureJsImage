import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { openImage } from '../src/blocks/node.ts'
import { openTiffDocument } from '../src/codecs/tiff.ts'
import { MemorySource } from '../src/source.ts'

// rasterio wrote this map and its smaller copies. See make.py beside it.
const folder = 'tests/fixtures/levels/'
const map = `${folder}odd.tif`
interface Level {
  readonly size: readonly [number, number]
  readonly transform: readonly number[]
  readonly middle: readonly [number, number]
}
const levels: readonly Level[] = JSON.parse(await readFile(`${folder}rasterio.json`, 'utf8'))

/** Pixel size and first corner, from the tags of a GeoTIFF. */
async function placeOf(bytes: Uint8Array | undefined) {
  if (!bytes) throw Error('There is no file')
  const [page] = (await openTiffDocument(new MemorySource(bytes))).topLevelDirectories
  const numbers = async (tag: number) => {
    const found = await page?.getTag(tag)
    return found?.kind === 'numbers' ? found.values.map(Number) : []
  }
  const [stepX, stepY] = await numbers(33550)
  const [, , , x, y] = await numbers(33922)
  return { size: [page?.width, page?.height], place: [stepX, stepY, x, y] }
}

/** 0.03 mm on the map, which is the rounding of a float64 after some steps. */
const near = (values: readonly number[]) => values.map((value) => expect.closeTo(value, 5))

describe('a smaller copy whose size is no whole part of the image', () => {
  it.each([1, 2, 3])('lies where rasterio puts level %i', async (level) => {
    const { size, transform, middle } = levels[level] ?? levels[0] ?? {}
    if (!size || !transform || !middle) throw Error('There is no level')
    const [stepX = 0, , left = 0, , stepY = 0, top = 0] = transform
    const small = openImage(map, { level })
    const part = openImage(map, { level, region: { x: 80, y: 64, width: 120, height: 100 } })
    const [whole, cut, matched, table] = await Promise.all([
      small.file({ format: 'tiff' }),
      part.file({ format: 'tiff' }),
      openImage(map)
        .match({ with: { open: { file: 'source', level } } })
        .file({ format: 'tiff' }),
      small.threshold({ above: 1 }).objects().table(),
    ])
    const place = near([stepX, -stepY, left, top])
    expect(await placeOf(whole.bytes)).toEqual({ size, place })
    // The other image takes over the grid of the copy.
    expect(await placeOf(matched.bytes)).toEqual({ size, place })

    const x = Math.floor((80 * size[0]) / 241)
    const y = Math.floor((64 * size[1]) / 197)
    expect((await placeOf(cut.bytes)).place).toEqual(
      near([stepX, -stepY, left + x * stepX, top + y * stepY]),
    )

    // A table counts full-resolution pixels of 30 m.
    const { centroidX, centroidY } = table.row(0)
    expect([500000 + 30 * Number(centroidX), 4200000 - 30 * Number(centroidY)]).toEqual(
      near(middle),
    )
  })
})
