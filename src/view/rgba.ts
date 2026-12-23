/** Bytes for a canvas from painted samples with 1, 3 or 4 channels. */
export function toRgba(bytes: Uint8Array, channels: number): Uint8ClampedArray<ArrayBuffer> {
  const pixels = bytes.length / channels
  const rgba = new Uint8ClampedArray(4 * pixels)
  if (channels === 4) rgba.set(bytes)
  else {
    const green = channels === 1 ? 0 : 1
    const blue = channels === 1 ? 0 : 2
    for (let i = 0, from = 0, to = 0; i < pixels; i++, from += channels, to += 4) {
      rgba[to] = bytes[from] ?? 0
      rgba[to + 1] = bytes[from + green] ?? 0
      rgba[to + 2] = bytes[from + blue] ?? 0
      rgba[to + 3] = 255
    }
  }
  return rgba
}
