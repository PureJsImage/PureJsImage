const places = [
  { text: 'Power', x: 10, y: 22, width: 28, height: 8 },
  { text: '23.4', x: 70, y: 22, width: 18, height: 8 },
]

/** A page of 120 by 60 points with one gray picture. `hidden` are operators for invisible words. */
export function scan(hidden = '') {
  const [width, height] = [240, 120]
  // Dark stripes stand for the letters.
  const isInk = (x: number, y: number) =>
    x % 4 < 2 &&
    places.some(
      (one) => x >= one.x && x < one.x + one.width && y >= one.y && y < one.y + one.height,
    )
  let picture = ''
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) picture += isInk(x / 2, y / 2) ? '\x20' : '\xff'
  const page = `q 120 0 0 60 0 0 cm /X Do Q ${hidden && `BT 3 Tr ${hidden} ET`}`
  const stream = (dictionary: string, data: string) =>
    `<< ${dictionary} /Length ${data.length} >>\nstream\n${data}\nendstream`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [4 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 60] /Resources << /Font << /F 3 0 R >> /XObject << /X 6 0 R >> >> /Contents 5 0 R >>',
    stream('', page),
    stream(
      `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /BitsPerComponent 8 /ColorSpace /DeviceGray`,
      picture,
    ),
  ]
  let file = '%PDF-1.4\n'
  let table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const [i, object] of objects.entries()) {
    table += `${String(file.length).padStart(10, '0')} 00000 n \n`
    file += `${i + 1} 0 obj\n${object}\nendobj\n`
  }
  const end = `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF\n`
  return new Uint8Array(Buffer.from(file + table + end, 'latin1'))
}

/** A made-up reader that knows the words of this page. */
export async function words({ width }: { readonly width: number }) {
  const size = width / 120
  return {
    by: 'reader 1.0',
    words: places.map(({ text, ...box }) => ({
      text,
      x: box.x * size,
      y: box.y * size,
      width: box.width * size,
      height: box.height * size,
      confidence: 0.95,
    })),
  }
}
