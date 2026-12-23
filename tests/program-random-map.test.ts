import { expect, it } from 'vitest'
import { grib1Fixture } from './helpers/instrument-arrays.ts'
import { createNetCdfClassicFixture } from './helpers/netcdf-classic-fixture.ts'
import type { Json } from './support/programs/engine.ts'
import { programsEngine } from './support/programs/programs-engine.ts'
import { repeat } from './support/programs/random.ts'

const engine = programsEngine()
const flip = { flip: { direction: 'horizontal' } }
async function part(name: string, data: Uint8Array, width: number, height: number, steps: Json[]) {
  const file = { id: name, input: { name, data }, open: {}, width, height, color: false }
  const region = { x: 0, y: 0, width, height }
  const failures = await repeat(engine, file, {
    file: name,
    rule: 'part',
    detail: '',
    open: {},
    steps: [{ region }, ...steps],
    tiles: [],
    part: [0, 0, 1, 0.5],
    memory: 1024 * 1024,
  })
  expect(failures).toEqual([])
}

it('matches the southern GRIB row to the bottom of a horizontal flip', async () => {
  const data = grib1Fixture()
  await part('map.grib', data, 3, 2, [flip])
})

it('still finds north when all the rows of a map have the same values', async () => {
  const side = 48
  const range = Array.from({ length: side }, (_, i) => i)
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: [
      { name: 'lat', length: side },
      { name: 'lon', length: side },
    ],
    variables: [
      ...['lat', 'lon'].map((name, i) => ({
        name,
        dimensions: [name],
        type: 'float' as const,
        attributes: [
          { name: 'units', type: 'char' as const, values: i ? 'degrees_east' : 'degrees_north' },
        ],
        values: range,
      })),
      {
        name: 'height',
        dimensions: ['lat', 'lon'],
        type: 'short',
        values: Array.from({ length: side * side }, (_, i) => i % side),
      },
    ],
  })
  if (!bytes) throw Error('Missing map')
  await part('flat.nc', bytes, side, side, [flip, { text: { text: 'N', size: 8 } }])
})
