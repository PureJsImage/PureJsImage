import sharp from 'sharp'

// A cutout with a smooth outline and a few veins. The second leaf has the same outline.
export async function sheet(background: string, copies: number) {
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
  const page = await sharp({ create: { width: 1240, height: 480, channels: 3, background } })
    .composite(overlays)
    .jpeg({ quality: 81 })
    .toBuffer()
  return { part, page }
}
