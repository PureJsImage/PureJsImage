// node benchmark/pdf/compare.ts < paths. One local file per line. Indices start at zero.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { ImageError } from '../../src/errors.ts'
import { openPdf } from '../../src/readers/pdf.ts'

const scratch = process.env.TMPDIR ?? resolve('../work/next/pdf')
mkdirSync(scratch, { recursive: true })
const files = readFileSync(0, 'utf8').split(/\r?\n/u).filter(Boolean)
const totals = {
  files: files.length,
  opened: 0,
  figures: 0,
  exact: 0,
  scans: 0,
  within: 0,
  differentFiles: 0,
}
/** Lay a picture on white. `opacity` has one byte for each pixel. */
const onWhite = (picture: Uint8Array, opacity: Uint8Array) =>
  picture.map((value, i) => {
    const share = (opacity[Math.floor(i / 3)] ?? 0) / 255
    return Math.round(value * share + 255 * (1 - share))
  })
/** The mask that pdfimages writes as the next picture. White is visible in both kinds of mask. */
const maskOf = (path: string, width: number, height: number, hard: boolean) =>
  sharp(path)
    .resize(width, height, hard ? { fit: 'fill', kernel: 'nearest' } : { fit: 'fill' })
    .toColourspace('b-w')
    .raw()
    .toBuffer()
const command = (tool: string, args: string[]) =>
  execFileSync(tool, args, {
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 128 << 20,
    timeout: 60000,
  })
function reason(e: unknown) {
  if (!(e instanceof ImageError)) return 'I/O or oracle failure'
  for (const label of [
    'JBIG2',
    'password',
    'CCITT',
    'JP2',
    'JPEG 2000',
    'JPEG',
    'ICC',
    'color space',
    'filter',
    'PDF structure',
    'decompressed',
  ])
    if (e.message.includes(label)) return `${e.code} ${label}`
  return e.code
}
function difference(a: Uint8Array, b: Uint8Array, page: boolean) {
  if (a.length !== b.length) return 'dimensions'
  let count = 0,
    sum = 0,
    max = 0
  for (let i = 0; i < a.length; i++) {
    const diff = Math.abs((a[i] ?? 0) - (b[i] ?? 0))
    if (diff) {
      sum += diff
      count++
      max = Math.max(diff, max)
    }
  }
  if (count && (!page || sum > a.length * 5))
    return `${count}/${a.length} channels, max ${max}, mean ${(sum / a.length).toFixed(4)}`
}
for (const [index, path] of files.entries()) {
  let failed = false
  const fail = (message: string) => {
    failed = true
    console.log(index, message)
  }
  try {
    const input = resolve(path)
    const pdf = await openPdf(readFileSync(input))
    totals.opened++
    const first = Number(process.env.PDF_FIRST ?? 1),
      last = Number(process.env.PDF_LAST ?? pdf.report.pageCount)
    const rowsOf = command('pdfimages', ['-f', String(first), '-l', String(last), '-list', input])
      .toString()
      .split('\n')
      .slice(2)
      .map((s) => s.trim().split(/\s+/u))
    const list = rowsOf.filter((c) => c[2] === 'image' || c[2] === 'stencil')
    const count = Number(/^Pages:\s+(\d+)/mu.exec(command('pdfinfo', [input]).toString())?.[1])
    if (count !== pdf.report.pageCount) fail('page count')
    const expected = pdf.pictures.filter((p) => p.page >= first && p.page <= last).length
    if (list.length !== expected) fail(`figure count ${expected} vs ${list.length}`)
    const pixels = async (selection: { page: number } | { dataset: number }) => {
      const dataset = await pdf.select(selection)
      const height = dataset.descriptor.axes.find((axis) => axis.id === 'y')?.length
      if (!height) throw new Error('Missing PDF height')
      let data: Uint8Array | undefined
      let width = 0,
        rows = 0
      for await (const block of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
        if (block.y !== rows) throw new Error('Missing PDF rows')
        if (block.height === height) return block
        width = block.width
        data ??= new Uint8Array(block.stride * height)
        data.set(block.data, rows * block.stride)
        rows += block.height
      }
      if (!data || rows !== height) throw new Error('Incomplete PDF picture')
      return { width, height, data }
    }
    for (const page of pdf.report.pages) {
      const n = page.page
      if (n < first || n > last) continue
      const flags = ['-f', String(n), '-l', String(n)]
      const rows = list.filter((c) => Number(c[0]) === n)
      if (rows.length !== page.count) fail(`page ${n} figure count ${page.count} vs ${rows.length}`)
      if (page.count) {
        const dir = mkdtempSync(join(scratch, 'pdf-'))
        try {
          const base = join(dir, 'figure')
          command('pdfimages', [...flags, '-png', input, base])
          for (let j = 0; j < page.count; j++) {
            const dataset = page.firstDataset + j
            totals.figures++
            try {
              const row = rows[j]
              const { width, height, data } = await pixels({ dataset })
              if (!row || width !== Number(row[3]) || height !== Number(row[4])) {
                fail(`dataset ${dataset} dimensions`)
                continue
              }
              const seq = Number(row[1]) - Number(rows[0]?.[1])
              const at = (i: number) => `${base}-${String(i).padStart(3, '0')}.png`
              const stored = await sharp(at(seq))
                .removeAlpha()
                .toColourspace('srgb')
                .raw()
                .toBuffer()
              const next = rowsOf[rowsOf.indexOf(row) + 1]
              const kind = next?.[2]
              const mask =
                kind === 'smask' || kind === 'mask'
                  ? await maskOf(at(seq + 1), width, height, kind === 'mask')
                  : undefined
              const seen = data.length === width * height * 4
              if (mask && !seen) fail(`dataset ${dataset} has no opacity`)
              const own = seen
                ? onWhite(
                    data.filter((_, i) => i % 4 < 3),
                    data.filter((_, i) => i % 4 === 3),
                  )
                : data
              const why = difference(own, mask ? onWhite(stored, mask) : stored, false)
              if (why) fail(`dataset ${dataset} ${why}`)
              else totals.exact++
            } catch (e) {
              fail(`dataset ${dataset} ${reason(e)}`)
            }
          }
        } finally {
          rmSync(dir, { recursive: true, force: true })
        }
      }
      if (page.scan) {
        totals.scans++
        try {
          const { width, height, data } = await pixels({ page: n })
          const ppm = command('pdftoppm', [
            ...flags,
            '-cropbox',
            '-singlefile',
            // Poppler counts both resolutions before it turns the page.
            page.rotation % 180 ? '-ry' : '-rx',
            String(((width - 0.0001) * 72) / page.width),
            page.rotation % 180 ? '-rx' : '-ry',
            String(((height - 0.0001) * 72) / page.height),
            input,
          ])
          const header = `P6\n${width} ${height}\n255\n`
          const why =
            ppm.subarray(0, header.length).toString() === header
              ? difference(data, ppm.subarray(header.length), true)
              : 'dimensions'
          if (why) fail(`page ${n} ${why}`)
          else totals.within++
        } catch (e) {
          fail(`page ${n} ${reason(e)}`)
        }
      }
    }
  } catch (e) {
    fail(reason(e))
  }
  if (failed) totals.differentFiles++
}
console.log(totals)
