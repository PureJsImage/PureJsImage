import { smallTiff } from './small-tiff.ts'

/** A gray TIFF with one page for each frame. The samples of a page lie before its directory. */
export function stackTiff(
  frames: number,
  size: number,
  paint: (frame: number, samples: Uint8Array) => void,
): Uint8Array<ArrayBuffer> {
  const pages = Array.from({ length: frames }, (_, frame) => {
    const samples = new Uint8Array(size * size)
    paint(frame, samples)
    return smallTiff({ width: size, height: size, bytesPerSample: 1, samples })
  })
  const page = (pages[0]?.length ?? 0) - 8
  const file = new Uint8Array(8 + frames * page)
  const view = new DataView(file.buffer)
  for (const [frame, bytes] of pages.entries()) {
    const start = frame * page
    if (frame === 0) file.set(bytes)
    else file.set(bytes.subarray(8), start + 8)
    const directory = new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true)
    const entries = view.getUint16(start + directory, true)
    for (let i = 0; i < entries; i++) {
      const entry = start + directory + 2 + i * 12
      if (view.getUint16(entry, true) === 273)
        view.setUint32(entry + 8, start + view.getUint32(entry + 8, true), true)
    }
    const next = start + directory + 2 + entries * 12
    view.setUint32(next, frame + 1 < frames ? start + page + directory : 0, true)
  }
  return file
}

/** A field of bright cells that move a little from frame to frame, with noise. */
export function movingCells(size: number) {
  let seed = 7
  const random = (n: number) => {
    seed = (seed * 48271) % 2147483647
    return seed % n
  }
  const cells = Array.from({ length: 40 }, () => ({
    x: random(size),
    y: random(size),
    radius: 3 + random(6),
    speed: random(9) / 40 - 0.1,
  }))
  const noise = Uint8Array.from({ length: 2 * size * size }, () => random(13))
  return (frame: number, samples: Uint8Array) => {
    for (let i = 0; i < samples.length; i++)
      samples[i] = 30 + (noise[i + ((frame * 977) % samples.length)] ?? 0)
    for (const { x, y, radius, speed } of cells)
      for (let dy = -radius; dy <= radius; dy++)
        for (let dx = -radius; dx <= radius; dx++) {
          const column = Math.round(x + speed * frame + dx)
          const row = Math.round(y - speed * frame + dy)
          if (dx * dx + dy * dy > radius * radius) continue
          if (column >= 0 && row >= 0 && column < size && row < size)
            samples[row * size + column] = 200
        }
  }
}
