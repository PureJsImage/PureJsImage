// Run each size in its own process with node --expose-gc.
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { openPdfPages } from '../../src/pdf-pages/index.ts'
import { streamObject } from '../../tests/helpers/pdf.ts'
import { pageFile } from '../../tests/helpers/pdf-page.ts'

if (process.argv[2] === 'size') {
  for (const extra of [false, true]) {
    const entry =
      "export * from './src/readers/pdf.ts'" +
      (extra ? "\nexport * from './src/pdf-pages/index.ts'" : '')
    const bundle = await build({
      stdin: { contents: entry, resolveDir: process.cwd() },
      write: false,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      minify: true,
      target: 'es2024',
    })
    const data = bundle.outputFiles[0]?.contents
    if (!data) throw Error('No bundle')
    console.log(extra ? 'combined' : 'reader', data.length, gzipSync(data, { level: 9 }).length)
  }
} else {
  const map = process.argv[2] === 'map'
  const dense = process.argv[2] === 'dense'
  const width = map || dense ? 1200 : Number(process.argv[2] ?? 1200)
  function drawMap() {
    const parts = ['0.4 w']
    for (let j = 0; j < 500; j++) {
      parts.push(`0 ${j * 2} m`)
      for (let i = 1; i <= 400; i++) parts.push(`${i * 2} ${j * 2 + (i % 2)} l`)
    }
    return `${parts.join('\n')} S`
  }
  const content = map
    ? drawMap()
    : dense
      ? `BT /A 7 Tf 7.6 TL 20 790 Td ${`(${'0123456789'.repeat(10)}) ' `.repeat(100)} ET`
      : `0.9 g 0 0 600 800 re f 0 g BT /A 12 Tf 14 TL 30 770 Td ${"(The quick brown fox jumps over the lazy dog.) ' ".repeat(48)} ET`
  const depth = Number(process.argv[3] ?? 0)
  const forms = Array.from({ length: depth }, (_, i) =>
    streamObject(
      `/Subtype/Form/BBox[0 0 600 840]/Group<</S/Transparency/I ${i % 2 === 0}>>/Resources<</XObject<</X ${6 + i} 0 R>>/ExtGState<</H<</ca .8>>>>>>`,
      i + 1 === depth ? '1 0 0 rg 0 0 600 840 re f' : '/H gs /X Do',
    ),
  )
  const pdf = pageFile(
    depth ? '/X Do' : content,
    depth ? '/XObject<</X 5 0 R>>' : '/Font<</A<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>',
    forms,
    '',
    '',
    map ? '800 1000' : width === 5000 ? '600 840' : '600 800',
  )
  global.gc?.()
  const base = process.memoryUsage().rss
  const start = performance.now()
  const doc = await openPdfPages(pdf)
  const page = await doc.draw(1, { width })
  const compiled = performance.now()
  let bytes = 0,
    max = 0,
    sum = 0
  for await (const band of page.dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
    bytes += band.data.length
    max = Math.max(max, band.data.byteLength)
    for (let i = 0; i < band.data.length; i += 193) sum += Number(band.data[i])
    band.release?.()
  }
  const peak = process.resourceUsage().maxRSS * 1024
  console.log({
    width,
    height: page.height,
    glyphs: page.notes.find((n) => n.kind.includes('Helvetica'))?.count,
    depth,
    ms: performance.now() - start,
    compile: compiled - start,
    peak,
    base,
    extra: peak - base,
    max,
    bytes,
    sum,
  })
}
