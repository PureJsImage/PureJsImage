import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import type { Box, TrueGap, TrueValue } from '../truth.ts'
import type { Maker } from './reports.ts'
import { line, reports, series, sheet, text } from './series.ts'

export const mixedFolder: Maker = async (tools, folder) => {
  const { code, draw, shuffle } = series(694)
  mkdirSync(join(folder, 'intake'))
  const values: TrueValue[] = [],
    gaps: TrueGap[] = [],
    items: string[] = [],
    answer: string[] = []
  const jobs = []
  let duplicate = ''
  for (const index of shuffle(Array.from({ length: 79 }, (_, i) => i))) {
    const ext =
      index < 34
        ? 'pdf'
        : index < 63
          ? 'jpg'
          : index < 76
            ? 'tif'
            : ['pdf', 'jpg', 'tif'][index - 76]
    const item = `${code()}.${ext}`,
      file = `intake/${item}`,
      out = join(folder, file)
    const name = 'rated'
    items.push(item)
    if (index >= 76) {
      writeFileSync(
        out,
        Buffer.from(
          ext === 'pdf' ? '%PDF-1.4\n1 0 obj' : ext === 'jpg' ? '\xff\xd8\xff\xe0' : 'II*\0',
          'latin1',
        ),
      )
      gaps.push({ item, name, reasons: ['file-damaged'] })
      continue
    }
    const device = index === 0 || draw(100) < 51 ? 'K-7' : ['K-17', 'K-70', 'K-1', 'R-7'][draw(4)]
    const power = 105 + draw(80)
    if (device === 'K-7') {
      answer.push(item)
      if (ext === 'tif') gaps.push({ item, name, reasons: ['not-stated'] })
      else
        values.push({
          item,
          name,
          value: power,
          unit: 'W',
          places: [],
          source: ext === 'pdf' ? { file, page: 1 } : { file },
        })
    }
    if (ext === 'pdf') {
      if (index === 0) duplicate = item
      jobs.push({
        out,
        title: 'Acceptance record',
        sheets: [
          sheet([
            text(45, 75, `Acceptance record  /  ${code()}`, 18, true),
            text(45, 123, `Device ${device}`, 15),
            line(45, 150, 550, 150),
            text(50, 182, `Rated power     ${power} W`),
            text(50, 218, `Test draw          ${power - 12} W`),
            text(50, 254, 'Supply               230 V'),
          ]),
        ],
      })
    } else if (ext === 'jpg') {
      const svg = `<svg width="670" height="400" xmlns="http://www.w3.org/2000/svg">
        <linearGradient id="steel"><stop stop-color="#969b9d"/><stop offset=".6" stop-color="#eee"/><stop offset="1" stop-color="#bbb"/></linearGradient>
        <rect width="670" height="400" fill="#38434c"/>
        <g transform="rotate(${draw(9) - 4} 335 200)" font-family="Liberation ${draw(2) ? 'Sans' : 'Mono'}" font-size="38">
        <rect x="43" y="35" width="584" height="330" rx="14" fill="url(#steel)"/>
        <circle cx="70" cy="60" r="7"/><circle cx="600" cy="340" r="7"/>
        <text x="116" y="113" font-weight="bold">MODEL  ${device}</text>
        <text x="116" y="181">Rated power  ${power} W</text>
        <text x="116" y="242">230 V   50 Hz</text>
        <text x="116" y="310">Serial  ${code()}</text></g></svg>`
      await sharp(Buffer.from(svg))
        .blur(0.65)
        .jpeg({ quality: 70 + draw(18) })
        .toFile(out)
    } else {
      const grains = Array.from(
        { length: 230 },
        () =>
          `<ellipse cx="${draw(420)}" cy="${draw(250)}" rx="${3 + draw(10)}" ry="${3 + draw(7)}" fill="rgb(${80 + draw(161)} 120 120)" stroke="white"/>`,
      )
      const image = `<svg width="420" height="300" xmlns="http://www.w3.org/2000/svg"><rect width="420" height="300" fill="#222"/>${grains.join('')}<rect y="250" width="420" height="50"/><text x="12" y="282" font-family="Liberation Sans" fill="white" font-size="22">Device ${device}   /   coating section</text></svg>`
      await sharp(Buffer.from(image))
        .toColourspace('b-w')
        .tiff({ compression: 'deflate', xres: 1000, yres: 1000, resolutionUnit: 'cm' })
        .toFile(out)
    }
  }
  reports(tools, jobs)
  const original = values.find((v) => v.item === duplicate)
  if (!original) throw new Error('Missing intake report')
  const item = `${code()}.pdf`,
    file = `intake/${item}`
  copyFileSync(join(folder, 'intake', duplicate), join(folder, file))
  items.push(item)
  answer.push(item)
  values.push({ ...original, item, source: { file, page: 1 } })
  return { items, answer, values, gaps }
}

// The writer asks for a single strip. Its bytes are a Group 4 stream ready for PDF.
function group4(tiff: Buffer) {
  if (tiff.toString('ascii', 0, 2) !== 'II') throw new Error('Expected a little endian TIFF')
  const dir = tiff.readUInt32LE(4)
  let offset = 0,
    length = 0
  for (let i = 0; i < tiff.readUInt16LE(dir); i++) {
    const pos = dir + 2 + i * 12,
      tag = tiff.readUInt16LE(pos)
    if (tag !== 273 && tag !== 279) continue
    if (tiff.readUInt32LE(pos + 4) !== 1) throw new Error('Expected one strip')
    if (tag === 273) offset = tiff.readUInt32LE(pos + 8)
    else length = tiff.readUInt32LE(pos + 8)
  }
  if (!offset || !length || offset + length > tiff.length) throw new Error('No fax data')
  return tiff.subarray(offset, offset + length)
}

const side = 504
function turned(x: number, y: number, degrees: number): Box {
  const angle = (degrees * Math.PI) / 180
  const corners = [
    [x, y - 12],
    [x + 28, y - 12],
    [x, y + 1],
    [x + 28, y + 1],
  ] as const
  const across = corners.map(
    ([u, v]) => 0.5 + (u / side - 0.5) * Math.cos(angle) - (v / side - 0.5) * Math.sin(angle),
  )
  const down = corners.map(
    ([u, v]) => 0.5 + (v / side - 0.5) * Math.cos(angle) + (u / side - 0.5) * Math.sin(angle),
  )
  return [Math.min(...across), Math.min(...down), Math.max(...across), Math.max(...down)]
}

export const scans: Maker = async (_, folder) => {
  const { draw, shuffle, code } = series(6002)
  const file = 'log.pdf'
  const items: string[] = [],
    values: TrueValue[] = [],
    gaps: TrueGap[] = []
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '']
  const kids = []
  for (const index of shuffle(Array.from({ length: 30 }, (_, i) => i))) {
    const page = items.length + 1,
      item = String(page),
      name = 'pressure'
    items.push(item)
    const dpi = [150, 200, 240, 300][draw(4)] ?? 150
    const size = (side * dpi) / 72
    const angle = [0, 1, -2, 3, 90, -90, -1, 2, -3, 0][index % 10] ?? 0
    const fax = index % 2 === 0
    const headings = shuffle(['Supply', 'Return', 'Test'])
    const rows = shuffle(['A', 'B', 'C', 'D', 'E', 'F'])
    const parts = [
      `<text x="54" y="70" font-family="Liberation ${draw(2) ? 'Sans' : 'Serif'}" font-size="21">Pressure log   /   ${code()}</text>
      <text x="54" y="101">Gauge readings in kPa</text>
      <path d="M52 164H452 M52 395H452" stroke="#333"/><text x="54" y="150">Circuit</text>`,
    ]
    for (const [r, row] of rows.entries()) {
      const y = 195 + r * 36
      parts.push(`<text x="74" y="${y}">${row}</text>`)
      for (const [col, label] of headings.entries()) {
        const x = 166 + col * 107
        if (!r) parts.push(`<text x="${x - 10}" y="150">${label}</text>`)
        const value = 112 + draw(721)
        const target = row === 'B' && label === 'Return'
        if (target && (index === 6 || index === 23)) {
          gaps.push({ item, name, reasons: ['unclear'] })
          parts.push(`<path d="M${x - 5} ${y - 16}l39 -2 2 20 -40 2Z"/>`)
        } else {
          parts.push(`<text x="${x}" y="${y}">${value}</text>`)
          if (target)
            values.push({
              item,
              name,
              value,
              unit: 'kPa',
              places: [{ file, page, box: turned(x, y, angle) }],
            })
        }
      }
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 504 504"><rect width="504" height="504" fill="white"/><g font-family="Liberation Mono" font-size="15" transform="rotate(${angle} 252 252)">${parts.join('')}</g></svg>`
    const paper = sharp(Buffer.from(svg)).removeAlpha().toColourspace('b-w').blur(0.7)
    const image = fax
      ? group4(
          await paper
            .tiff({ compression: 'ccittfax4', bitdepth: 1, tileHeight: 4096, miniswhite: true })
            .toBuffer(),
        )
      : await paper.linear(0.92, 6).jpeg({ quality: 68 }).toBuffer()
    const filter = fax
      ? `1 /Filter/CCITTFaxDecode/DecodeParms<</K -1/Columns ${size}/Rows ${size}>>`
      : '8 /Filter/DCTDecode'
    const id = objects.length + 1
    kids.push(`${id} 0 R`)
    const show = 'q 504 0 0 504 0 0 cm /Scan Do Q'
    objects.push(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 504 504]/Resources<</XObject<</Scan ${id + 2} 0 R>>>>/Contents ${id + 1} 0 R>>`,
      `<</Length ${show.length}>>stream\n${show}\nendstream`,
      `<</Type/XObject/Subtype/Image/Width ${size}/Height ${size}/ColorSpace/DeviceGray/BitsPerComponent ${filter}/Length ${image.length}>>stream\n${image.toString('latin1')}\nendstream`,
    )
  }
  objects[1] = `<</Type/Pages/Count ${kids.length}/Kids[${kids.join(' ')}]>>`
  let pdf = '%PDF-1.5\n%\xff\xff\xff\xff\n'
  const offsets = objects.map((obj, i) => {
    const offset = pdf.length
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`
    return `${String(offset).padStart(10, '0')} 00000 n \n`
  })
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<</Root 1 0 R/Size ${objects.length + 1}>>\nstartxref\n${pdf.length}\n%%EOF\n`
  writeFileSync(join(folder, file), pdf, 'latin1')
  return { items, values, gaps, answer: values.map((v) => v.item) }
}
