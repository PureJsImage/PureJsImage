/** Where a PDF begins. The format allows up to 1,024 bytes of something else before the header. */
export function pdfStart(b: Uint8Array): number {
  const end = Math.min(b.length - 8, 1024)
  for (let i = 0; i <= end; i++) {
    if (
      b[i] === 37 &&
      b[i + 1] === 80 &&
      b[i + 2] === 68 &&
      b[i + 3] === 70 &&
      b[i + 4] === 45 &&
      (b[i + 5] === 49 || b[i + 5] === 50) &&
      b[i + 6] === 46
    )
      return i
  }
  return -1
}
