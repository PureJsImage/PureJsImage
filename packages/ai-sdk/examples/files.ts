/** A PDF with a page for each list of lines, in 12 point Helvetica from the top of a Letter page. */
export function pdf(pages: readonly (readonly string[])[]) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  for (const [i, lines] of pages.entries()) {
    const text = lines
      .map(
        (line, at) =>
          `BT /F1 12 Tf 72 ${700 - 24 * at} Td (${line.replace(/[\\()]/gu, '\\$&')}) Tj ET`,
      )
      .join('\n')
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`,
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    )
  }
  let file = '%PDF-1.4\n'
  const places = objects.map((object, i) => {
    const place = file.length
    file += `${i + 1} 0 obj\n${object}\nendobj\n`
    return `${String(place).padStart(10, '0')} 00000 n \n`
  })
  const table = file.length
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.join('')}`
  file += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`
  return new TextEncoder().encode(file)
}

/** An ImageJ stack: 8-bit planes of one size, in the order z, then channel. */
export function stack(
  { width, height, channels, slices }: Record<'width' | 'height' | 'channels' | 'slices', number>,
  sample: (x: number, y: number, channel: number, slice: number) => number,
) {
  const planes = channels * slices
  const note = new TextEncoder().encode(
    `ImageJ=1.53t\nimages=${planes}\nchannels=${channels}\nslices=${slices}\nhyperstack=true\nmode=grayscale\n\0`,
  )
  const size = width * height
  const first = 8 + note.length + planes * size
  const start = first + (first & 1)
  const tags = 9
  const directory = 2 + 12 * tags + 4
  const bytes = new Uint8Array(start + planes * directory)
  const view = new DataView(bytes.buffer)
  bytes.set([0x49, 0x49, 42, 0])
  view.setUint32(4, start, true)
  bytes.set(note, 8)
  for (let plane = 0; plane < planes; plane++) {
    const data = 8 + note.length + plane * size
    for (let i = 0; i < size; i++)
      bytes[data + i] = sample(
        i % width,
        Math.floor(i / width),
        plane % channels,
        Math.floor(plane / channels),
      )
    let at = start + plane * directory
    view.setUint16(at, tags, true)
    at += 2
    for (const [tag, type, count, value] of [
      [256, 4, 1, width],
      [257, 4, 1, height],
      [258, 3, 1, 8],
      [259, 3, 1, 1],
      [262, 3, 1, 1],
      [270, 2, note.length, 8],
      [273, 4, 1, data],
      [278, 4, 1, height],
      [279, 4, 1, size],
    ] as const) {
      view.setUint16(at, tag, true)
      view.setUint16(at + 2, type, true)
      view.setUint32(at + 4, count, true)
      if (type === 3) view.setUint16(at + 8, value, true)
      else view.setUint32(at + 8, value, true)
      at += 12
    }
    view.setUint32(at, plane + 1 < planes ? at + 4 : 0, true)
  }
  return bytes
}
