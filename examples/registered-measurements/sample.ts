/** Generated microscope and detector controls. No vendor bytes. */
export function examplePair(variant: 'A' | 'B' | 'C' = 'A') {
  const encoder = new TextEncoder()
  const shifted = variant === 'B'
  const imageHeader = encoder.encode(
    `Gwyddion Simple Field 1.0\nXRes = 10\nYRes = 8\nXReal = 1e-5\nYReal = 8e-6\nXOffset = ${shifted ? '1.5e-6' : '5e-7'}\nYOffset = 5e-7\nXYUnits = m\n`,
  )
  const offset = Math.ceil((imageHeader.length + 1) / 4) * 4
  const image = new Uint8Array(offset + 320)
  image.set(imageHeader)
  const pixels = new DataView(image.buffer)
  for (let p = 0; p < 80; p++) {
    const x = (p % 10) + (shifted ? 1 : 0),
      y = Math.floor(p / 10)
    const inside = x >= 2 && x < 6 && y >= 2 && y < 6
    pixels.setFloat32(
      offset + p * 4,
      variant === 'C' ? 80 - p : inside ? 200 + x + y : x + 7 * y,
      true,
    )
  }
  const spd = new Uint8Array(1068 + 80)
  const map = new DataView(spd.buffer)
  spd.set(encoder.encode('MAPSPECTRA_DATA'))
  spd.set(encoder.encode('field.bmp'), 48)
  for (const [i, v] of [1001, 20, 5, 4, 2, 2, 1068, 1].entries()) map.setUint32(16 + 4 * i, v, true)
  for (let p = 0; p < 20; p++) {
    const i = p % 5,
      j = Math.floor(p / 5)
    map.setUint16(
      1068 + 4 * p,
      100 * j + 10 * i + 1 + (variant === 'C' ? 5 : shifted ? 1 : 0),
      true,
    )
    map.setUint16(1070 + 4 * p, 1 + i + 5 * j, true)
  }
  const spc = new Uint8Array(3848)
  const spectrum = new DataView(spc.buffer)
  spectrum.setFloat32(0, 0.7, true)
  spectrum.setUint32(28, 3840, true)
  spectrum.setUint16(32, 2, true)
  spectrum.setUint32(384, 500, true)
  spectrum.setFloat32(448, 1, true)
  spectrum.setFloat32(452, 1.5, true)
  spectrum.setUint32(3840, 3420 + (variant === 'C' ? 100 : shifted ? 20 : 0), true)
  spectrum.setUint32(3844, 210, true)
  const ipr = new Uint8Array(264)
  const calibration = new DataView(ipr.buffer)
  calibration.setUint16(0, 334, true)
  calibration.setFloat32(64, 2, true)
  calibration.setFloat32(68, 2, true)
  return { image, spd, spc, ipr }
}

export const particle = {
  schemaVersion: 1,
  id: 'particle',
  axisIds: ['x', 'y'],
  fixedIndices: [],
  coordinateSpace: 'physical',
  units: ['m', 'm'],
  geometry: { kind: 'rectangle', x: 2.5e-6, y: 2.5e-6, width: 4e-6, height: 4e-6 },
} as const
export const detectorWindows = [
  { name: 'A', unit: 'keV', from: 1, to: 1 },
  { name: 'B', unit: 'keV', from: 1.5, to: 1.5 },
] as const
export const controlPatches = {
  size: [6, 6],
  overlap: [2, 2],
  halo: 1,
  channels: [0],
  spacing: { x: 1, y: 1, unit: 'pixel' },
  layout: 'HWC',
  dtype: 'native',
  sampling: 'nearest',
  kind: 'intensity',
  padding: { mode: 'edge' },
} as const

export const controlFit = {
  model: 'affine',
  reflected: true,
  pairs: [
    { from: { x: 0, y: 0 }, to: { x: 5, y: 0 } },
    { from: { x: 10, y: 0 }, to: { x: 0, y: 0 } },
    { from: { x: 0, y: 8 }, to: { x: 5, y: 4 } },
    { from: { x: 10, y: 8 }, to: { x: 0, y: 4 } },
    { from: { x: 2, y: 2 }, to: { x: 4, y: 1 }, role: 'checkpoint' },
  ],
} as const
