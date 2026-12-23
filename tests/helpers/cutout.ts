import sharp from 'sharp'

// A cutout with a smooth outline and a few veins. The second leaf has the same outline.
export async function sheet(background: string, copies: number, scan = false) {
  function leaf(flip: boolean) {
    const width = 144,
      height = 244
    const data = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const u = x - 72,
          v = y - 122
        if ((u * u) / (2700 * (1 + v / 200)) + (v * v) / 13000 > 1) continue
        const i = 4 * (y * width + x)
        const tone =
          125 +
          23 * Math.sin(u / (flip ? 11 : -7) + v / 21) +
          18 * Math.sin(v / 13 + (u * u) / 310) +
          9 * Math.sin((u * v) / 70)
        data[i] = data[i + 1] = data[i + 2] = tone
        data[i + 3] = 255
      }
    return sharp(data, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer()
  }
  const part = await leaf(false)
  const similar = await leaf(true)
  const overlays = []
  for (let i = 0; i < 4; i++) {
    const input = i < copies ? part : similar
    const small = await sharp(input).resize(63).png().toBuffer()
    const turned = await sharp(small)
      .rotate(39 + i * 52, { background: '#0000' })
      .png()
      .toBuffer({ resolveWithObject: true })
    overlays.push({
      input: turned.data,
      left: Math.round(158 + i * 310 - turned.info.width / 2),
      top: Math.round(240 - turned.info.height / 2),
    })
  }
  const width = 1240,
    height = 480
  let paper = sharp({ create: { width, height, channels: 3, background } })
  if (scan) {
    const data = await paper.raw().toBuffer()
    let seed = 31
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i += 3) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        const noise = (seed >>> 29) - 4
        const delta = Math.round((10 * x) / width) - 5 + noise
        for (let c = i; c < i + 3; c++) data[c] = Number(data[c]) + delta
      }
    }
    paper = sharp(data, { raw: { width, height, channels: 3 } })
    // A printed 1 below the first leaf and another against a neighboring leaf.
    const one = Buffer.from(
      '<svg width="14" height="20"><path stroke="white" stroke-width="3" fill="none" d="M2 6 L7 2 V18 M2 18 H12"/></svg>',
    )
    overlays.push({ input: one, left: 151, top: 323 }, { input: one, left: 461, top: 251 })
  }
  const page = await paper.composite(overlays).jpeg({ quality: 81 }).toBuffer()
  return { part, page }
}
