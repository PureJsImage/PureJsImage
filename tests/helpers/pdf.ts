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
/** The second page shows the picture mirrored. */
export function twoPages() {
  const items = parts()
  items[1] = (items[1] ?? '').replace('3 0 R', '3 0 R 6 0 R').replace('/Count 1', '/Count 2')
  items.push(
    '<</Type/Page/Parent 2 0 R/Contents 7 0 R>>',
    streamObject('', '-2 0 0 1 2 0 cm /X Do'),
  )
  return objects(items)
}

// Store page 3 inside object stream 6. A hybrid file is laid out as Word writes it. The first table
// marks the page as free, and a later empty table points to the stream with its real place. With
// `listed`, the first table points to the stream itself and has this other page.
export function packedPdf(hybrid: boolean, listed?: string) {
  const items = parts()
  const page = items[2] ?? ''
  items[2] = listed ?? 'null'
  items.push(streamObject('/Type/ObjStm/N 1/First 4', `3 0 ${page}`))
  const file = objects(items)
  const offset = file.indexOf('xref')
  const header = file.subarray(0, offset)
  const rows = Buffer.alloc(8 * 7)
  for (let i = 1; i < 8; i++) {
    const at = i * 7
    rows[at] = i === 3 ? 2 : 1
    rows.writeUInt32BE(i === 3 ? 6 : i === 7 ? offset : header.indexOf(`${i} 0 obj`), at + 1)
  }
  const entries = hybrid ? rows.subarray(21, 28) : rows
  const xref = streamObject(
    `/Type/XRef /W[1 4 2]/Root 1 0 R/Size 8 ${hybrid ? '/Index [3 1]' : ''}`,
    entries.toString('latin1'),
  )
  const object = Buffer.from(`7 0 obj\n${xref}\nendobj\n`, 'latin1')
  const entry = `${String(header.indexOf('3 0 obj')).padStart(10, '0')} 00000 `
  const lines = file.subarray(offset, file.indexOf('trailer')).toString()
  const start = offset + object.length
  const trailer = (more: string) => `trailer\n<</Root 1 0 R/Size 8${more}>>\n`
  const first = listed
    ? lines + trailer(`/XRefStm ${offset}`)
    : lines.replace(`${entry}n`, '0000000000 65535 f') + trailer('')
  const last = listed ? '' : `xref\n0 0\n${trailer(`/Prev ${start}/XRefStm ${offset}`)}`
  return Buffer.concat([
    header,
    object,
    Buffer.from(
      hybrid
        ? `${first}${last}startxref\n${start + (listed ? 0 : first.length)}\n%%EOF\n`
        : `startxref\n${offset}\n%%EOF\n`,
    ),
  ])
}

// Four synthetic ink samples. To reproduce the stream, encode these bytes as a 2 x 2 x 4
// uint8 array with imagecodecs.jpeg2k_encode(codecformat='J2K', reversible=False).
// [0,128,255,32, 128,0,255,128, 255,32,128,0, 32,255,128,0]. Enable MCT in COD.
export function inkFigure() {
  const bytes = Buffer.from(
    'ff4fff510032000000000002000000020000000000000000000000020000000200000000000000000004070101070101070101070101' +
      'ff52000c00000001000004040000ff5c0005424000ff640025000143726561746564206279204f70656e4a5045472076657273696f6e20322e352e34' +
      'ff90000a0000000000290001ff93df8028077006638fdf80280e704df487cfb40803c4df80180c0fa0ffd9',
    'hex',
  )
  bytes[bytes.indexOf(Buffer.of(255, 82)) + 8] = 1
  return pdf(
    draw,
    streamObject(
      '/Subtype/Image /Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace/DeviceCMYK /Filter/JPXDecode',
      bytes.toString('latin1'),
    ),
  )
}

// Pillow saved the two indices [0, 1] as a 2 by 1 grayscale JP2 with one resolution.
// Set sRGB in colr and add the same red and blue table as the PDF.
export function indexedJpx(table = 'ff00000000ff', mapping = '000001000000010100000102') {
  const data = Buffer.from(
    '0000000c6a5020200d0a870a00000014667479706a703220000000006a703220000000556a703268' +
      '000000166968647200000001000000020001070700000000000f636f6c7201000000000010' +
      `0000001470636c72000203070707${table}00000014636d6170${mapping}` +
      '000000866a703263ff4fff510029000000000002000000010000000000000000000000020000000100000000000000000001070101' +
      'ff52000c00000001000004040001ff5c00044040ff640025000143726561746564206279204f70656e4a5045472076657273696f6e20322e352e34' +
      'ff90000a0000000000140001ff93df801805e857ffd9',
    'hex',
  )
  return pdf(
    draw,
    streamObject(
      '/Subtype/Image/Width 2/Height 1/Filter/JPXDecode/ColorSpace[/Indexed/DeviceRGB 1 <ff00000000ff>]',
      data.toString('latin1'),
    ),
  )
}
