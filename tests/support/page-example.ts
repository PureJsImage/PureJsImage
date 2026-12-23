// The page blocks need unsigned scan samples. The other examples use measured heights.
export function pageExample(name: string) {
  if (
    !['despeckle', 'evenLight', 'pageFacts', 'removeBorders', 'rectify', 'straighten'].includes(
      name,
    )
  )
    return
  const header = new TextEncoder().encode('P5\n80 70\n255\n')
  const pixels = Uint8Array.from({ length: 80 * 70 }, (_, i) =>
    Math.floor(i / 80) % 12 < 3 ? 25 : 242,
  )
  return Buffer.concat([header, pixels])
}
