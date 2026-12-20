/** Two observations at the same location. The second spectrum has a wider sample and fewer bins. */
export function mlaExample() {
  const xpoints = new Uint8Array(83 + 84)
  const v = new DataView(xpoints.buffer)
  const jkf = new Uint8Array(0x120 + 1040 + 96 + 64 + 40 + 2 + 16 + 128 + 2)
  const b = new DataView(jkf.buffer)
  const put = (p: number, ...values: number[]) =>
    values.forEach((n, i) => {
      b.setUint32(p + 4 * i, n, true)
    })
  const frame = 0x120 + 1040,
    particle = frame + 96,
    image = particle + 64,
    points = image + 42
  put(0, 0x44b4a)
  put(16, jkf.length)
  put(0x120, 2, 0xc1c, 1040)
  put(frame, 3, 0x5dc, jkf.length - frame - 2, 0, 71, 71, 1)
  put(frame + 40, 8, 6)
  put(particle, 9, 0x64a, jkf.length - particle - 2)
  put(particle + 36, 2, 1, 6, 5)
  put(image, 1, 0xa28, 42, 0, 4, 4, 4, 2)
  jkf.set([241, 27], image + 40)
  put(points, 2, 0xa64, 144, 2)
  for (const [i, offset] of [0, 83].entries()) {
    xpoints.set([90, i, 3, 0, 2], offset)
    v.setUint16(offset + 12, 3, true)
    v.setUint16(offset + 14, 2, true)
    v.setUint16(offset + 40, 1, true)
    v.setUint16(offset + 42, 1, true)
    v.setUint16(offset + 70, 3 - i, true)
    v.setUint32(offset + 76, 3 + i, true)
    xpoints.set(i ? [0, 1, 255, 255] : [9, 17, 224], offset + 80)
    const link = points + 16 + 64 * i
    put(link + 8, offset, 0, 83 + i, 3, 2)
    put(link + 40, 1, 1)
  }
  jkf.set([255, 255], jkf.length - 2)
  return { xpoints, jkf }
}
