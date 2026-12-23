import { open, opendir } from 'node:fs/promises'
import { join, parse } from 'node:path'
import type { Area } from '../engine/types.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import { commandInput, inspectionOptions } from '../inspect/cli.ts'
import { inspect } from '../inspect/node.ts'
import { inspectionInput } from '../inspect/source.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import type { SizeOptions } from '../view/model-sizes.ts'
import { commandArguments, onceEach } from './arguments.ts'

// Only names in the chosen directory can select files. PDF names never become paths.
async function fontsIn(directory: string, signal?: AbortSignal) {
  const fonts = new Map<string, Uint8Array>()
  let left = 64 << 20
  let entries = 0
  const folder = await opendir(directory).catch(() => {
    throw invalidInput('Give --fonts a readable directory containing font files.')
  })
  for await (const item of folder) {
    signal?.throwIfAborted()
    if (++entries > 4096) throw limitExceeded('Choose a font folder with at most 4096 entries.')
    if (!item.isFile() || !/\.(?:ttf|otf|pfa|pfb|cff)$/iu.test(item.name)) continue
    const { name } = parse(item.name)
    if (fonts.has(name)) throw invalidInput(`Keep only one font named ${name} in --fonts.`)
    const handle = await open(join(directory, item.name))
    try {
      const { size } = await handle.stat()
      if (size > left || fonts.size >= 128)
        throw limitExceeded('Choose up to 128 fonts totaling at most 64 MiB.')
      left -= size
      const data = new Uint8Array(size)
      for (let offset = 0; offset < size; ) {
        const { bytesRead } = await handle.read(data, offset, size - offset)
        if (!bytesRead) throw invalidInput('A font file changed. Try again.')
        offset += bytesRead
      }
      fonts.set(name, data)
    } finally {
      await handle.close()
    }
  }
  if (!fonts.size) throw invalidInput('Put font files such as Helvetica.ttf in the --fonts folder.')
  return Object.fromEntries(fonts)
}

async function document(
  input: string | URL,
  { limits, signal }: InspectionOptions,
  fonts?: string,
) {
  const { openPdfPages } = await import('../pdf-pages/node.ts')
  const file =
    input instanceof URL
      ? (await inspectionInput(input, { ...(signal && { signal }) })).input
      : input
  return openPdfPages(file, {
    ...(limits && { limits }),
    ...(signal && { signal }),
    ...(fonts !== undefined && { fonts: await fontsIn(fonts, signal) }),
  })
}

/** Keep scans at their native size, and leave figure selection to the existing reader. */
export async function commandPage(
  input: string | URL,
  options: InspectionOptions,
  fonts?: string,
  view?: { zoom: Area | undefined; size: SizeOptions },
  width?: number,
) {
  if (
    options.dataset !== undefined ||
    (options.page === undefined &&
      !/\.pdf$/iu.test(typeof input === 'string' ? input : input.pathname))
  )
    return
  const { page: number, limits, signal, reader } = options
  const { pdf } = await inspect(input, {
    ...(number !== undefined && { page: number }),
    ...(limits && { limits }),
    ...(signal && { signal }),
    ...(reader && { reader }),
  })
  const page = pdf?.pages[0]
  if (!page || (options.page === undefined && pdf.pageCount !== 1) || page.scan) return
  const paper = await document(input, options, fonts)
  try {
    const { drawDetail, pageWidth } = await import('../pdf-pages/detail.ts')
    const detail = view?.zoom && (await drawDetail(paper, page.page, view.zoom, view.size))
    const drawn =
      detail?.drawn ??
      (await paper.draw(page.page, { width: width ?? pageWidth(paper, page.page) }))
    return { drawn, detail, number: page.page }
  } finally {
    paper.close()
  }
}

const string = { type: 'string' } as const
export async function textCommand(args: string[], signal: AbortSignal) {
  const { positionals, values, tokens } = commandArguments('text', args, {
    page: string,
    fonts: string,
    limits: string,
    json: { type: 'boolean' },
  })
  onceEach(tokens)
  const [file, ...more] = positionals
  if (!file || more.length) throw invalidInput('Use purejsimage text paper.pdf --page 1 [--json].')
  const input = commandInput(file)
  const options = await inspectionOptions(values, signal)
  const number = options.page ?? 1
  const { pdf } = await inspect(input, { ...options, page: number })
  const scan = pdf?.pages[0]
  const { pageWidth } = await import('../pdf-pages/detail.ts')
  const paper = await document(input, options, values.fonts)
  try {
    const width = scan?.scan
      ? Math.max(1, Math.round(scan.width * scan.scale))
      : pageWidth(paper, number)
    const result = await paper.text(number, { width })
    if (values.json) return JSON.stringify({ page: number, ...result })
    for (const note of result.notes) process.stderr.write(`${JSON.stringify(note)}\n`)
    return result.lines
      .map((line) => line.map((word) => word[0]).join(' '))
      .join('\n')
      .replace(/[\p{Cc}&&[^\n]]/gv, '�')
  } finally {
    paper.close()
  }
}
