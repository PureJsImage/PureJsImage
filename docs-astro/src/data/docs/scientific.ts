import type { Method } from './types.ts'

export const scientific: readonly Method[] = [
  {
    id: 'read-scientific-value',
    name: 'readScientificValue',
    runtime: 'Node.js',
    unreleased: true,
    signature:
      'readScientificValue(dataset: ScientificDataset, request: { x: number; y: number; plane?: ScientificPlaneSelection; signal?: AbortSignal }): Promise<number>',
    summary:
      'Read the number stored at one pixel of a scientific dataset, such as one height in a GSF scan.',
    parameters: [
      {
        name: 'dataset',
        type: 'ScientificDataset',
        description:
          'A dataset from `document.openDataset()`. It must store one component per pixel.',
      },
      {
        name: 'request.x',
        type: 'number',
        description:
          'Column on the horizontal display axis, counted from 0. It must be an integer inside the plane.',
      },
      {
        name: 'request.y',
        type: 'number',
        description:
          'Row on the vertical display axis, counted from 0. It must be an integer inside the plane.',
      },
      {
        name: 'request.plane',
        type: 'ScientificPlaneSelection',
        default: 'the only readable order of a two-axis dataset',
        description:
          'The same `{ displayAxes, fixedIndices, resolutionLevel? }` selection that `measureScientificPlane()` takes. Leave it out only when the dataset has exactly two axes and can read them in one order. Otherwise the call fails and the error lists the axis ids.',
      },
      {
        name: 'request.signal',
        type: 'AbortSignal',
        default: 'undefined',
        description: 'Cancel the read with an AbortController. `plane.signal` also works.',
      },
    ],
    returns:
      'A promise for the stored value as a number, with the same scaling as `readPlane()` and `rasterBlockToNumericTile()`, for example FITS `BSCALE` and `BZERO`. 64-bit integers are returned when they fit a number exactly. No-data values, NaN and infinity are returned as stored.',
    example: `import { readScientificValue } from 'purejsimage/scientific'
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { gsfReader } from 'purejsimage/scientific/readers/gsf'

const file = await gsfReader.open(await createScientificPathContext('hela-z.gsf'))
const field = await file.openDataset('surface')
const a = await readScientificValue(field, { x: 144, y: 81 })
const b = await readScientificValue(field, { x: 81, y: 144 })
console.log(a.toExponential(), b.toExponential(), 'm')
console.log(((a - b) * 1e9).toFixed(2), 'nm')
await file.close?.()`,
    expected:
      'Save `hela-z.gsf` from https://purejsimage.com/demo-data/scientific/hela/hela-z.gsf beside the script. It prints `1.3661323237101897e-6 1.3583223790192278e-6 m` and `7.81 nm`.',
    pitfall:
      'Each call makes one plane read. To read many values, read a region with `dataset.readPlane()` or measure it with `measureScientificPlane()` instead of calling this in a loop.',
    memory:
      'The helper reads a 1 × 1 region and releases it before returning. How much the reader loads around that pixel depends on the file format.',
    related: [],
    source: 'src/scientific/value.ts',
    guide: { href: '/scientific/gsf/', label: 'Measure heights in a GSF file' },
  },
]
