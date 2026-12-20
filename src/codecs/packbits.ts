import { truncatedInput } from '../errors.ts'

export const decodePackBits = (
  encoded: Uint8Array,
  expectedBytes: number,
  exact = false,
): Uint8Array => {
  const output = new Uint8Array(expectedBytes)
  let sourceOffset = 0
  let outputOffset = 0
  while (sourceOffset < encoded.byteLength && outputOffset < expectedBytes) {
    const controlByte = encoded[sourceOffset]
    if (controlByte === undefined) break
    sourceOffset += 1
    const control = controlByte > 127 ? controlByte - 256 : controlByte
    if (control >= 0) {
      const count = control + 1
      if (sourceOffset + count > encoded.byteLength || outputOffset + count > expectedBytes) {
        throw truncatedInput(
          exact
            ? 'PackBits literal exceeds particle image'
            : 'TIFF PackBits literal run exceeds its strip',
        )
      }
      output.set(encoded.subarray(sourceOffset, sourceOffset + count), outputOffset)
      sourceOffset += count
      outputOffset += count
    } else if (control >= -127) {
      const value = encoded[sourceOffset]
      const count = 1 - control
      if (value === undefined || outputOffset + count > expectedBytes) {
        throw truncatedInput(
          exact
            ? 'PackBits repeat exceeds particle image'
            : 'TIFF PackBits repeat run exceeds its strip',
        )
      }
      output.fill(value, outputOffset, outputOffset + count)
      sourceOffset += 1
      outputOffset += count
    }
  }
  if (outputOffset !== expectedBytes || (exact && sourceOffset !== encoded.length)) {
    throw truncatedInput(
      `${exact ? '' : 'TIFF '}PackBits produced ${outputOffset} of ${expectedBytes} bytes`,
    )
  }
  return output
}
