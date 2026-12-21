import { throwIfAborted } from '../abort.ts'
import type { ScientificDataset } from '../scientific/dataset.ts'
import { copyNativePlane } from '../scientific/native-plane.ts'
import type { NativeSelection } from './selection.ts'

/** Sample pixel centers from just the requested rows. Keep original indices on the public selection. */
export async function sampleGrid(
  { dataset, request }: NativeSelection,
  width: number,
  height: number,
  pixelBytes: number,
) {
  const { x, y, signal } = request
  const { descriptor } = dataset
  const row = new Uint8Array(request.width * pixelBytes)
  const offsets = new Uint32Array(width)
  for (let i = 0; i < width; i++)
    offsets[i] = Math.floor(((i + 0.5) * request.width) / width) * pixelBytes
  const data = new Uint8Array(width * height * pixelBytes)
  let out = 0
  for (let j = 0; j < height; j++) {
    throwIfAborted(signal)
    const sourceY = y + Math.floor(((j + 0.5) * request.height) / height)
    await copyNativePlane(dataset, { ...request, y: sourceY, height: 1 }, row, request.width)
    for (let i = 0; i < width; i++) {
      const offset = offsets[i] ?? 0
      for (let b = 0; b < pixelBytes; b++) data[out++] = row[offset + b] ?? 0
    }
  }
  // Reuse the scalar renderer's validity, range and palette logic on the sampled bytes.
  const sampled: ScientificDataset = {
    descriptor,
    async *readPlane() {
      yield {
        x,
        y,
        width,
        height,
        stride: width * pixelBytes,
        format: {
          channels: descriptor.components.length,
          sampleType: descriptor.sampleType,
          planar: false,
        },
        data,
      }
    },
  }
  return { dataset: sampled, request: { ...request, width, height }, data }
}
