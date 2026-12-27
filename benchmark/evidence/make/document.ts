// One description of a page, three programs that write it: Chrome, Ghostscript and ReportLab.
import { spawnSync } from 'node:child_process'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Browser } from 'playwright'
import type { Box, PagePlace } from '../truth.ts'

export type Op =
  | {
      readonly kind: 'text'
      /** `after` goes on where the last text ended. */
      readonly x: number | 'after'
      /** The line that the letters stand on. */
      readonly y: number
      readonly size: number
      readonly text: string
      readonly bold?: boolean | undefined
      readonly align?: 'left' | 'center' | 'right'
      readonly mark?: string | undefined
    }
  | {
      readonly kind: 'line'
      readonly x1: number
      readonly y1: number
      readonly x2: number
      readonly y2: number
      readonly width?: number
    }
  | {
      readonly kind: 'fill'
      readonly x: number
      readonly y: number
      readonly w: number
      readonly h: number
      readonly gray: number
    }
  | {
      readonly kind: 'photo'
      readonly file: string
      readonly x: number
      readonly y: number
      readonly w: number
      readonly h: number
      readonly crop?: Box | undefined
      readonly mirror?: boolean | undefined
      readonly mark?: string | undefined
    }
/** `turn` draws a wide page on a tall one. With `key` the page says that it is turned, with `drawn` it does not. */
export interface Sheet {
  readonly width: number
  readonly height: number
  readonly turn?: 'key' | 'drawn'
  readonly ops: readonly Op[]
}
export type Mark = (id: string) => string
export type Document =
  | {
      readonly by: 'chrome'
      readonly html: (mark: Mark) => string
      /** Ghostscript writes the finished file again, with its own idea of how to store photos. */
      readonly again?: boolean
    }
  | { readonly by: 'ghostscript' | 'reportlab' | 'scan'; readonly sheets: readonly Sheet[] }

export interface Tools {
  readonly browser: Browser
  readonly python: string
  /** A folder for files that nobody gets. */
  readonly scratch: string
}

/** Runs a program and stops the build when it fails. */
export function run(command: string, args: readonly string[]) {
  // Ubuntu lets Ghostscript keep its temporary files in /tmp only. They are small and gone when it ends.
  const env = command === 'gs' ? { ...process.env, TMPDIR: '/tmp' } : process.env
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    env,
    maxBuffer: 512 * 1024 * 1024,
  })
  if (error) throw new Error(`Cannot start ${command}`, { cause: error })
  if (status !== 0) throw new Error(`${command} failed: ${stderr.toString().slice(-2000)}`)
  return stdout
}

/** Colors that are far enough apart to be told from each other in a drawn page. */
function color(index: number): readonly [number, number, number] {
  return [255 - 8 * (index % 12), 8 * (Math.floor(index / 12) % 20), 16 * Math.floor(index / 240)]
}

/**
 * Writes the document, and a second one in which each marked thing has a color of its own behind it. The second one is
 * drawn, and the colored parts are the true places. No program has to find or read words for that.
 */
export async function writePdf(
  tools: Tools,
  root: string,
  file: string,
  title: string,
  document: Document,
) {
  const target = join(root, file)
  const twin = join(tools.scratch, `${file.replaceAll('/', '_')}.marks.pdf`)
  mkdirSync(dirname(target), { recursive: true })
  const ids: string[] = []
  const colorOf = (id: string) => {
    if (!ids.includes(id)) ids.push(id)
    return color(ids.indexOf(id))
  }
  if (document.by === 'chrome') {
    await print(
      tools.browser,
      document.html(() => ''),
      target,
    )
    const style = (id: string) => ` style="background:rgb(${colorOf(id).join()})" data-mark`
    await print(tools.browser, document.html(style), twin)
    if (document.again)
      for (const path of [target, twin]) {
        const first = join(tools.scratch, 'first.pdf')
        renameSync(path, first)
        distill(first, path)
      }
  } else {
    const plain = document.sheets
    const marked = plain.map((sheet) => ({
      ...sheet,
      ops: sheet.ops.map((op) =>
        'mark' in op && op.mark ? { ...op, color: colorOf(op.mark) } : op,
      ),
    }))
    if (document.by === 'ghostscript') {
      ghostscript(tools, title, plain, target)
      ghostscript(tools, title, marked, twin)
    } else {
      const job = `${twin}.json`
      const jobs = [
        { out: target, title, sheets: plain },
        { out: twin, title, sheets: marked },
      ]
      writeFileSync(job, JSON.stringify(jobs))
      run(tools.python, ['-I', join(import.meta.dirname, 'draw.py'), job])
      if (document.by === 'scan')
        for (const [path, kind] of [
          [target, 'paper'],
          [twin, 'marks'],
        ] as const)
          run(tools.python, ['-I', join(import.meta.dirname, 'scan.py'), path, kind])
    }
  }
  return findMarks(twin, file, ids)
}

export async function print(browser: Browser, html: string, target: string) {
  const page = await browser.newPage()
  try {
    await page.setContent(html, { waitUntil: 'load' })
    const bytes = await page.pdf({ preferCSSPageSize: true, printBackground: true })
    // The time of printing is the only thing that changes between two runs.
    const text = bytes.toString('latin1').replace(/D:\d{14}/g, 'D:20260914090000')
    writeFileSync(target, Buffer.from(text, 'latin1'))
  } finally {
    await page.close()
  }
}

const quoted = (text: string) => text.replace(/[\\()]/g, (sign) => `\\${sign}`)
type Colored = Op & { readonly color?: readonly [number, number, number] }
function ghostscript(
  { scratch }: Tools,
  title: string,
  sheets: readonly (Omit<Sheet, 'ops'> & { readonly ops: readonly Colored[] })[],
  target: string,
) {
  const lines = [
    '%!PS',
    '/latin { findfont dup length dict begin { 1 index /FID ne { def } { pop pop } ifelse } forall',
    // Place 45 of this encoding is a minus sign. The names of the devices have a hyphen.
    '/Encoding ISOLatin1Encoding dup length array copy dup 45 /hyphen put def currentdict end definefont pop } bind def',
    '/Plain /Helvetica latin /Strong /Helvetica-Bold latin',
    `[ /Title (${quoted(title)}) /DOCINFO pdfmark`,
  ]
  for (const sheet of sheets) {
    const { width, height, turn } = sheet
    lines.push(
      `<< /PageSize [${turn ? `${height} ${width}` : `${width} ${height}`}] >> setpagedevice gsave`,
    )
    if (turn === 'key') lines.push('[ {ThisPage} << /Rotate 90 >> /PUT pdfmark')
    if (turn) lines.push(`${height} 0 translate 90 rotate`)
    for (const op of sheet.ops) {
      if (op.kind === 'text') {
        const back = { left: 0, center: 0.5, right: 1 }[op.align ?? 'left']
        lines.push(
          `/${op.bold ? 'Strong' : 'Plain'} findfont ${op.size} scalefont setfont`,
          `(${quoted(op.text)}) dup stringwidth pop /w exch def`,
          op.x === 'after' ? '/x last def' : `${op.x} w ${back} mul sub /x exch def`,
        )
        if (op.color)
          lines.push(
            `${op.color.map((part) => part / 255).join(' ')} setrgbcolor x ${height - op.y} w ${0.72 * op.size} rectfill`,
          )
        lines.push(`0 setgray x ${height - op.y} moveto show /last x w add def`)
      } else if (op.kind === 'line')
        lines.push(
          `0 setgray ${op.width ?? 0.6} setlinewidth ${op.x1} ${height - op.y1} moveto ${op.x2} ${height - op.y2} lineto stroke`,
        )
      else if (op.kind === 'fill')
        lines.push(`${op.gray} setgray ${op.x} ${height - op.y - op.h} ${op.w} ${op.h} rectfill`)
      else throw new Error('Photos are drawn with Chrome or ReportLab')
    }
    lines.push('grestore showpage')
  }
  const source = join(scratch, `${target.replaceAll('/', '_').slice(-80)}.ps`)
  writeFileSync(source, Buffer.from(lines.join('\n'), 'latin1'))
  distill(source, target)
}
function distill(source: string, target: string) {
  run('gs', [
    ...['-q', '-dBATCH', '-dNOPAUSE', '-dSAFER', '-sDEVICE=pdfwrite', '-dAutoRotatePages=/None'],
    // Without this, the profile of a photo is written with a length of 0.
    '-sColorConversionStrategy=RGB',
    ...['-dOmitInfoDate=true', '-dOmitID=true', '-dOmitXMP=true', `-sOutputFile=${target}`, source],
  ])
}

function findMarks(pdf: string, file: string, ids: readonly string[]) {
  const places = new Map<string, PagePlace>()
  if (!ids.length) return places
  const count = Number(/Pages:\s+(\d+)/.exec(run('pdfinfo', [pdf]).toString())?.[1])
  const names = new Map(ids.map((id, index) => [color(index).join(), id]))
  for (let page = 1; page <= count; page++) {
    const plain = [
      '-aa',
      'no',
      '-aaVector',
      'no',
      '-r',
      '144',
      '-f',
      String(page),
      '-l',
      String(page),
    ]
    const drawn = run('pdftoppm', [...plain, pdf])
    const [header, w, h] =
      /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(drawn.subarray(0, 64).toString('latin1')) ?? []
    if (!header) throw new Error(`Cannot draw ${pdf}`)
    const width = Number(w)
    const height = Number(h)
    const found = new Map<string, [number, number, number, number]>()
    for (let y = 0, i = header.length; y < height; y++)
      for (let x = 0; x < width; x++, i += 3) {
        const red = drawn[i] ?? 0
        if (red < 160 || (drawn[i + 1] ?? 0) > 200 || (drawn[i + 2] ?? 0) > 200) continue
        const id = names.get(`${red},${drawn[i + 1]},${drawn[i + 2]}`)
        if (!id) continue
        const box = found.get(id)
        if (!box) found.set(id, [x, y, x + 1, y + 1])
        else {
          box[0] = Math.min(box[0], x)
          box[2] = Math.max(box[2], x + 1)
          box[3] = y + 1
        }
      }
    for (const [id, [left, top, right, bottom]] of found) {
      if (places.has(id)) throw new Error(`The mark ${id} is on two pages of ${file}`)
      places.set(id, {
        file,
        page,
        box: [left / width, top / height, right / width, bottom / height],
      })
    }
  }
  const lost = ids.find((id) => !places.has(id))
  if (lost) throw new Error(`The mark ${lost} cannot be seen in ${file}`)
  return places
}
