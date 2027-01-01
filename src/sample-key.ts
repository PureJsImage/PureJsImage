// Mix the high word too, so sampling does not repeat every 2^32 pixels.
export const sampleKey = (position: number): number => {
  let key = position
  if (position >= 2 ** 32) key ^= Math.imul(Math.floor(position / 2 ** 32), 2_654_435_761)
  key = Math.imul(key ^ (key >>> 16), 2_246_822_507)
  key = Math.imul(key ^ (key >>> 13), 3_266_489_909)
  return (key ^ (key >>> 16)) >>> 0
}
