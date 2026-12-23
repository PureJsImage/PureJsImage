/** Analysis choices for one specific 69-G acquisition. No vendor pixels. */
const point = (x: number, y: number) => ({ x: x + 0.5, y: y + 0.5 })
// Feature pixels on the backscatter image and on the sum of the native counts.
const pairs = [
  { from: point(122, 539), to: point(124, 579) },
  { from: point(146, 644), to: point(149, 681) },
  { from: point(456, 538), to: point(452, 577) },
  { from: point(905, 253), to: point(906, 291) },
  { from: point(282, 543), to: point(283, 583), role: 'checkpoint' },
  { from: point(541, 432), to: point(537, 474), role: 'checkpoint' },
  { from: point(168, 433), to: point(168, 466), role: 'checkpoint' },
] as const
const fit = { model: 'similarity', reflected: false, pairs } as const
const recipe = {
  roi: {
    schemaVersion: 1,
    id: 'crack',
    coordinateSpace: 'pixel',
    axisIds: ['x', 'y'],
    fixedIndices: [],
    geometry: {
      kind: 'polygon',
      points: [
        { x: 514, y: 272 },
        { x: 536, y: 263 },
        { x: 547, y: 275 },
        { x: 524, y: 281 },
      ],
    },
  },
  windows: [
    { name: 'low', unit: 'keV', from: 1.595, to: 1.895 },
    { name: 'high', unit: 'keV', from: 6.195, to: 6.595 },
  ],
}

export const allendeRequest = {
  schemaVersion: 1,
  operation: 'registered-spectrum',
  imageDataset: 'image',
  detectorDataset: 'map',
  recipe,
  alignment: {
    kind: 'landmarks',
    direction: 'image-to-detector',
    pairId: '3d993170777ed0fd0b16983e29c5f8829dd87b00435ac054eaef7443f2289834',
    ...fit,
  },
  patches: {
    size: [24, 24],
    halo: 2,
    overlap: [5, 5],
    extent: { x: 510, y: 259, width: 41, height: 27 },
    spacing: { x: 1, y: 1, unit: 'pixel' },
    channel: 0,
    layout: 'HWC',
    sampling: 'nearest',
    policy: 'core',
    padding: { mode: 'edge' },
  },
} as const
