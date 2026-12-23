export const signature = Uint8Array.of(0, 0, 0, 12, 0x6a, 0x50, 0x20, 0x20, 0x0d, 0x0a, 0x87, 0x0a)

export const isJp2 = (header: Uint8Array): boolean => {
  if (header.byteLength < signature.byteLength) return false
  for (let index = 0; index < signature.byteLength; index += 1) {
    if (header[index] !== signature[index]) return false
  }
  return true
}

// SOC, SIZ and the Part 15 capability bit in Rsiz.
export const isRawHt = (header: Uint8Array): boolean =>
  header[0] === 255 &&
  header[1] === 79 &&
  header[2] === 255 &&
  header[3] === 81 &&
  ((header[6] ?? 0) & 64) !== 0

export const isJpeg2000 = (header: Uint8Array): boolean => isJp2(header) || isRawHt(header)
