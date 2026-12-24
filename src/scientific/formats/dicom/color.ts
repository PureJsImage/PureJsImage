// The full range matrix of DICOM PS3.3 C.7.6.3.1.2. Luminance is a whole number, so each term can
// be rounded before it is added. Green has two terms, which are added in units of 2^-20.
const redOf = new Int16Array(256)
const blueOf = new Int16Array(256)
const greenOfCb = new Int32Array(256)
const greenOfCr = new Int32Array(256)
for (let value = 0; value < 256; value++) {
  const chroma = value - 128
  redOf[value] = Math.floor(1.402 * chroma + 0.5)
  blueOf[value] = Math.floor(1.772 * chroma + 0.5)
  greenOfCb[value] = Math.round(((-0.114 * 1.772) / 0.587) * chroma * 2 ** 20)
  greenOfCr[value] = Math.round(((-0.299 * 1.402) / 0.587) * chroma * 2 ** 20) + 2 ** 19
}

const clamp = (value: number) => (value < 0 ? 0 : value > 255 ? 255 : value)

/** Change interleaved 8-bit YBR_FULL pixels to RGB in place. */
export function ybrToRgb(pixels: Uint8Array): void {
  for (let at = 0; at + 2 < pixels.length; at += 3) {
    const y = pixels[at] ?? 0
    const cb = pixels[at + 1] ?? 0
    const cr = pixels[at + 2] ?? 0
    pixels[at] = clamp(y + (redOf[cr] ?? 0))
    pixels[at + 1] = clamp(y + (((greenOfCb[cb] ?? 0) + (greenOfCr[cr] ?? 0)) >> 20))
    pixels[at + 2] = clamp(y + (blueOf[cb] ?? 0))
  }
}

/** Two pixels of YBR_FULL_422 are stored as Y1 Y2 Cb Cr. Each gets the color of both. */
export function expandPairs(pairs: Uint8Array, pixels: Uint8Array): void {
  for (let from = 0, to = 0; from + 3 < pairs.length; from += 4, to += 6) {
    const cb = pairs[from + 2] ?? 0
    const cr = pairs[from + 3] ?? 0
    pixels[to] = pairs[from] ?? 0
    pixels[to + 1] = cb
    pixels[to + 2] = cr
    pixels[to + 3] = pairs[from + 1] ?? 0
    pixels[to + 4] = cb
    pixels[to + 5] = cr
  }
}

/** Put the samples of one color plane at their place among interleaved pixels. */
export function placeSamples(
  plane: Uint8Array,
  pixels: Uint8Array,
  sample: number,
  bytesPerSample: 1 | 2,
): void {
  if (bytesPerSample === 1) {
    for (let from = 0, to = sample; from < plane.length; from++, to += 3)
      pixels[to] = plane[from] ?? 0
    return
  }
  for (let from = 0, to = sample * 2; from + 1 < plane.length; from += 2, to += 6) {
    pixels[to] = plane[from] ?? 0
    pixels[to + 1] = plane[from + 1] ?? 0
  }
}
