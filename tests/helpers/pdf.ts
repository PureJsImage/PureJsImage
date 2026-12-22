// Synthetic pictures only. Offsets and stream lengths count bytes.
export const streamObject = (dict: string, data: string) =>
  `<<${dict} /Length ${data.length}>>\nstream\n${data}\nendstream`
export const gray = (data: string, extra = '') =>
  streamObject(
    `/Subtype/Image /Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace/DeviceGray ${extra}`,
    data,
  )
export const draw = '2 0 0 1 0 0 cm /X Do'
export function objects(parts: string[], trailer = '') {
  let pdf = '%PDF-1.7\n'
  let entries = '0000000000 65535 f \n'
  for (const [i, part] of parts.entries()) {
    entries += `${String(pdf.length).padStart(10, '0')} 00000 n \n`
    pdf += `${i + 1} 0 obj\n${part}\nendobj\n`
  }
  const start = pdf.length
  return Buffer.from(
    pdf +
      `xref\n0 ${parts.length + 1}\n${entries}trailer\n<</Size ${parts.length + 1}/Root 1 0 R ${trailer}>>\nstartxref\n${start}\n%%EOF\n`,
    'latin1',
  )
}
export function parts(code = draw, picture = gray('\0\xff'), attrs = '', extra: string[] = []) {
  return [
    '<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Count 1/Kids[3 0 R]/Resources<</XObject<</X 5 0 R/Y 6 0 R>>>>/MediaBox[0 0 2 1] ${attrs}>>`,
    '<</Type/Page/Parent 2 0 R/Contents 4 0 R>>',
    streamObject('', code),
    picture,
    ...extra,
  ]
}
export const pdf = (...args: Parameters<typeof parts>) => objects(parts(...args))
