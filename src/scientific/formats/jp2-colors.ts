/** Expand the stored colors to 16 bits only on the copy used for a picture. */
export function stretchColor16(
  output: Uint16Array,
  channels: number,
  levels: Float64Array,
  input: Uint16Array | Int16Array | Int32Array = output,
) {
  if (input === output && levels.every((v, i) => v === (i % 2 ? 65535 : 0))) return
  const factors = new Float64Array(channels)
  for (let c = 0; c < channels; c++)
    factors[c] = 65535 / ((levels[2 * c + 1] ?? 65535) - (levels[2 * c] ?? 0))
  // Read in order. For mixed signed and unsigned components the input can be twice as wide.
  for (let i = 0; i < input.length; ) {
    for (let c = 0; c < channels; c++, i++) {
      const value = ((input[i] ?? 0) - (levels[2 * c] ?? 0)) * (factors[c] ?? 1)
      output[i] = Math.min(65535, Math.max(0, Math.round(value)))
    }
  }
}
