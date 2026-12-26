import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { openFits } from 'purejsimage/scientific/readers/fits'
import { describe, expect, it } from 'vitest'
import {
  comparePositions,
  readTessRows,
  tessFields,
} from '../benchmark/astronomy/tess-asteroid-read.ts'
import expected from './fixtures/tess-asteroid/expected.json' with { type: 'json' }

// Real rows of three NASA TESS cutouts that follow the asteroid (929) Algunde. Astropy cut them and
// made every expected value. See benchmark/astronomy/TESS-ASTEROID.md.
const { pieces } = expected
type Piece = keyof typeof pieces
const read = (name: Piece) =>
  readFile(new URL(`./fixtures/tess-asteroid/${name}.fits.gz`, import.meta.url))

/** What differs from Astropy: names of fields, then the sky positions. Empty when all agree. */
const differences = async (name: Piece, input: Uint8Array): Promise<readonly string[]> => {
  const digests = new Map(tessFields.map((field) => [field, createHash('sha256')]))
  const actual = await readTessRows(input, (field, samples) => digests.get(field)?.update(samples))
  const { maxPixels, otherCorners } = comparePositions(actual, pieces[name])
  return [
    ...tessFields.filter(
      (field) => digests.get(field)?.digest('hex') !== pieces[name].fields[field],
    ),
    ...(maxPixels < 1e-4 ? [] : ['position']),
    ...(otherCorners === 0 ? [] : ['corner']),
  ]
}

describe('TESS observations of an asteroid', () => {
  it.each([
    {
      // All 16 columns, so the reader fetches each selected field by itself. Complete rows with and
      // without a quality flag. Then the asteroid leaves the detector: two rows with some missing
      // numbers in FLUX and FLUX_ERR, and two rows with only missing numbers.
      name: 'sector72-ccd2',
      rows: { rows: 11, flagged: 5, partlyMissing: 2, allMissing: 2 },
      quality: [2048, 2176, 2048, 0, 40, 32, 0, 0, 0, 0, 0],
    },
    {
      // Only the nine fields, so the reader fetches many rows at once. The asteroid enters the
      // detector: 46 rows with only missing numbers, 91 with some and 8 complete rows. The first
      // batch of 128 rows ends between two rows with some missing numbers. Then six complete rows,
      // two of them with a flag.
      name: 'sector72-ccd3',
      rows: { rows: 151, flagged: 2, partlyMissing: 91, allMissing: 46 },
      quality: [...new Array<number>(147).fill(0), 168, 32, 0, 0],
    },
    {
      // Another sector, all 16 columns. In row 5 the corner of the crop is closest to a half pixel.
      // The last four crops start below the first detector row, so they miss some numbers.
      name: 'sector92-ccd4',
      rows: { rows: 15, flagged: 8, partlyMissing: 4, allMissing: 0 },
      quality: [0, 168, 32, 32, 0, 0, 2048, 2216, 2080, 2080, 2048, 0, 0, 0, 0],
    },
  ] as const)('reads $name with the values and positions of Astropy', async (piece) => {
    const { name, rows, quality } = piece
    expect(pieces[name]).toMatchObject(rows)
    const bytes = await read(name)
    const table = await (await openFits(bytes)).openTable(1)
    expect(table.rowCount).toBe(rows.rows)
    expect(await table.readColumn('QUALITY', { count: rows.rows })).toEqual(quality)
    expect(await differences(name, bytes)).toEqual([])
  })

  it('notices a changed number, a lost NaN, a shifted row and a wrong WCS card', async () => {
    const name = 'sector92-ccd4'
    const original = gunzipSync(await read(name))
    const table = await (await openFits(original)).openTable(1)
    const { dataByteOffset } = table.hdu
    const { rowBytes } = table
    const flux = table.columns.find((column) => column.name === 'FLUX')
    if (!flux) throw new Error('Missing FLUX')
    const change = (edit: (bytes: Buffer) => unknown) => {
      const bytes = Buffer.from(original)
      edit(bytes)
      return differences(name, bytes)
    }
    const sample = (row: number, index: number) =>
      dataByteOffset + row * rowBytes + flux.byteOffset + index * 4

    expect(await change(() => {})).toEqual([])
    // The smallest possible step of one float32 number.
    expect(
      await change((bytes) => {
        const at = sample(3, 112)
        bytes.writeUInt32BE(bytes.readUInt32BE(at) + 1, at)
      }),
    ).toEqual(['FLUX'])
    expect(
      await change((bytes) => {
        expect(bytes.readFloatBE(sample(14, 0))).toBeNaN()
        bytes.writeFloatBE(0, sample(14, 0))
      }),
    ).toEqual(['FLUX'])
    // Row 7 again in place of row 8.
    const shifted = await change((bytes) => {
      const from = dataByteOffset + 7 * rowBytes
      bytes.copyWithin(from + rowBytes, from, from + rowBytes)
    })
    expect(shifted).toEqual([...tessFields, 'position'])
    // One digit of a distortion coefficient: -1.9498E-05 becomes -1.9488E-05.
    const at = original.indexOf('A_2_0   = -1.9498')
    expect(at).toBeGreaterThan(0)
    expect(await change((bytes) => bytes.write('A_2_0   = -1.9488', at, 'latin1'))).toEqual([
      'position',
    ])
  })
})
