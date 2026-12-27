function makePdf(pages: readonly string[]) {
  const ids = pages.map((_, i) => 4 + 2 * i)
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Kids[${ids.map((id) => `${id} 0 R`).join(' ')}]/Count ${ids.length}>>`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
    ...pages.flatMap((commands, i) => [
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + 2 * i} 0 R>>`,
      `<</Length ${commands.length}>>\nstream\n${commands}\nendstream`,
    ]),
  ]
  let file = '%PDF-1.4\n'
  let table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  objects.forEach((object, i) => {
    table += `${String(file.length).padStart(10, '0')} 00000 n \n`
    file += `${i + 1} 0 obj\n${object}\nendobj\n`
  })
  const start = file.length
  file += `${table}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${start}\n%%EOF\n`
  return Buffer.from(file, 'latin1')
}

export function report() {
  const text = (x: number, y: number, s: string) => `BT /F1 10 Tf ${x} ${y} Td (${s}) Tj ET`
  return makePdf([
    '1 0 0 rg 10 5 40 10 re f 0 g\n' +
      [
        ['Frequency', 'Power (dBm)'],
        ['2.4 GHz', '12.1'],
        ['5.8 GHz', '23.4'],
      ]
        .map(([a = '', b = ''], i) => `${text(12, 80 - i * 22, a)} ${text(112, 80 - i * 22, b)}`)
        .join('\n'),
  ])
}

export const direct = `import { run } from './image.js'
export default async file => run(file)`

export const bound = 'export default async tools => tools.run()'
