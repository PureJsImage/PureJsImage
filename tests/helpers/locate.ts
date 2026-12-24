import { encodeGsf } from '../../src/scientific/formats/gsf.ts'

// Two independent textures with a grid of identical squares. Larger squares
// preserve many more corners, even though the gaps still differ.
export function editedPair(side: number, square: number) {
  let seed = 53
  const texture = () =>
    Array.from({ length: side * side }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed >>> 24
    })
  const a = texture()
  const b = texture()
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++)
      if (x % 40 < square && y % 40 < square) b[y * side + x] = Number(a[y * side + x])
  const file = (values: number[]) => encodeGsf({ width: side, height: side, values })
  return { part: file(a), whole: file(b) }
}
