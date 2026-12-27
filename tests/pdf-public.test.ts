import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { compareCommand } from '../src/blocks/compare/cli.ts'
import { textCommand } from '../src/cli/pdf.ts'
import { convertCommand } from '../src/convert/cli.ts'
import { convert, locate, openImage, openView } from '../src/index.ts'
import { selectionCommand } from '../src/inspect/action-cli.ts'
import { pageWidth } from '../src/pdf-pages/detail.ts'
import { openPdfPages } from '../src/pdf-pages/node.ts'
import { viewCommand } from '../src/view/cli.ts'
import { objects, pdf, twoPages } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { tableOffset, textFontFixture } from './text-font-fixture.ts'

const file = pageFile(
  '1 0 0 rg 0 0 20 20 re f BT /F 10 Tf 10 80 Td (Figure 3) Tj ET',
  '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>',
)
async function drawing(width = 100) {
  const paper = await openPdfPages(file)
  try {
    return await paper.draw(1, { width })
  } finally {
    paper.close()
  }
}

it('reads a drawn region, releases it and enforces the read budget', async () => {
  const page = await drawing(3000)
  let released = 0
  const dataset = {
    descriptor: page.dataset.descriptor,
    async *readPlane(request: Parameters<typeof page.dataset.readPlane>[0]) {
      expect(request.width).toBeLessThan(3000)
      for await (const block of page.dataset.readPlane(request))
        yield {
          ...block,
          release() {
            released++
            block.release?.()
          },
        }
    },
  }
  const region = { x: 10, y: 2900, width: 2, height: 1 }
  const image = openImage({ ...page, dataset }).region(region)
  const pixels = await image.pixels()
  expect([...pixels.data]).toEqual([255, 0, 0, 255, 0, 0])
  expect(released).toBeGreaterThan(0)
  await expect(
    openImage(page, { limits: { maxExecutionBytes: 1 } })
      .region(region)
      .pixels(),
  ).rejects.toThrow(/execution/)
  await expect(openImage(page, { limits: { maxPixels: 1 } }).pixels()).rejects.toThrow(/maxPixels/)
  await expect(openView({ ...page, width: 3 })).rejects.toThrow(/dimensions/)
  await expect(convert(page, { format: 'png' }, { signal: AbortSignal.abort() })).rejects.toThrow()
})

it('keeps drawing notes through conversion, look, compare, locate and view', async () => {
  const page = await drawing()
  const { bytes, report, program } = await convert(page, { format: 'png' })
  expect(report).toContain('Courier')
  expect(JSON.stringify(program)).not.toContain('descriptor')
  const comparison = await openImage(bytes).compare({ with: page }).table()
  expect(comparison.row(0).different).toBe(0)
  expect(comparison.report).toContain('Courier')
  expect((await openImage(page).look()).report).toContain('Courier')
  expect((await locate(bytes, { in: page })).notes?.join()).toContain('Courier')
  const view = await openView(page)
  try {
    expect(view.notes.join()).toContain('Courier')
  } finally {
    await view.close()
  }
  expect((await openImage(page).pixels()).width).toBe(100)
})

it('uses the word grid for view and draws the detail again with a supplied font', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'paper-'))
  const signal = new AbortController().signal
  const path = join(folder, 'paper.pdf'),
    out = join(folder, 'part.png')
  const page = [path, '--page', '1']
  try {
    await writeFile(
      path,
      pageFile(
        '1 0 0 rg BT /F 10 Tf 10 80 Td (A) Tj ET',
        '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>',
      ),
    )
    expect(await textCommand(page, signal)).toBe('A')
    const words: unknown = JSON.parse(await textCommand([...page, '--json'], signal))
    expect(words).toMatchObject({
      width: 1092,
      height: 1092,
      lines: [[['A', 109, expect.any(Number), expect.any(Number), expect.any(Number)]]],
    })
    await writeFile(join(folder, 'Courier.ttf'), textFontFixture())
    const detail = await viewCommand(
      [
        ...page,
        '--max-edge',
        '320',
        '--fonts',
        folder,
        '--zoom',
        '80,100,120,150',
        '--output',
        out,
      ],
      signal,
    )
    expect(detail).toMatchObject({
      fileSize: { width: 1092, height: 1092 },
      region: { x: 80, y: 100, width: 120, height: 150 },
      zoom: expect.stringContaining('--fonts'),
    })
    if (!('pictureSize' in detail)) throw Error('Missing detail')
    const width = detail.pictureSize.width
    expect(width).toBeGreaterThan(120)
    const paper = await openPdfPages(path, { fonts: { Courier: textFontFixture() } })
    const times = width / 120
    const region = { x: 80 * times, y: 100 * times, width, height: 150 * times }
    const drawn = await paper.draw(1, { width: 1092 * times, region })
    paper.close()
    const actual = await openImage(await readFile(out)).pixels()
    const expected = await openImage(drawn).pixels()
    expect(
      actual.data instanceof Uint8Array &&
        expected.data instanceof Uint8Array &&
        Buffer.compare(actual.data, expected.data),
    ).toBe(0)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('gives each page shape the largest size that a model gets without a resize', async () => {
  const sizes = []
  for (const box of ['612 792', '595.28 841.89', '960 540']) {
    const paper = await openPdfPages(
      objects([
        '<</Type/Catalog/Pages 2 0 R>>',
        '<</Type/Pages/Count 1/Kids[3 0 R]>>',
        `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${box}]>>`,
      ]),
    )
    sizes.push(pageWidth(paper, 1))
    paper.close()
  }
  expect(sizes).toEqual([952, 924, 1456])
})
it('keeps scan and figure samples, and prints notes for a page with text', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'paper-'))
  const signal = new AbortController().signal
  const path = join(dir, 'paper.pdf')
  const page = ['--page', '1']
  try {
    await writeFile(path, pdf())
    expect(await convertCommand([path, join(dir, 'scan.png'), ...page], signal)).toMatchObject({
      width: 2,
      height: 1,
    })
    await writeFile(path, pdf('q 2 0 0 1 0 0 cm /X Do Q 0 0 1 1 re f'))
    expect(
      await convertCommand([path, join(dir, 'figure.png'), '--dataset', '0'], signal),
    ).toMatchObject({ width: 2, height: 1 })
    await writeFile(
      path,
      pageFile(
        '1 0 0 rg BT /F 10 Tf 10 80 Td (A) Tj ET',
        '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>',
      ),
    )
    expect(
      await convertCommand([path, join(dir, 'all.png'), ...page, '--width', '150'], signal),
    ).toMatchObject({ width: 150, report: expect.stringContaining('Courier') })
    expect(
      await selectionCommand(
        'preview',
        [path, '--output', join(dir, 'preview.png'), ...page, '--region', '0,0,48,48'],
        signal,
      ),
    ).toMatchObject({ notes: [expect.stringContaining('Courier')] })
    expect(
      await compareCommand([path, path, ...page, '--region', '0,0,48,48'], signal),
    ).toMatchObject({
      different: 0,
      report: expect.stringContaining('Courier'),
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('tells the shell user what each file needs next', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'paper-'))
  const run = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ['src/analysis/measurements/cli.ts', ...args],
      { encoding: 'utf8' },
    )
    return { status, stdout, stderr }
  }
  try {
    const picture = join(dir, 'part.png')
    await writeFile(picture, (await convert(pdf(), { page: 1, format: 'png' })).bytes)
    const scan = join(dir, 'my scan.pdf')
    await writeFile(scan, twoPages())
    // A PDF can come without an ending, for example from arXiv.
    const letter = join(dir, '1706.03762')
    await writeFile(letter, file)

    const { status, stdout, stderr } = run('text', scan)
    expect([status, stdout]).toEqual([0, `=== ${scan} p. 1\n=== ${scan} p. 2\n`])
    expect(stderr).toContain('p. 1-2  No stored words. Use --words tesseract')
    expect(run('text', scan, '--page', '2').stderr).not.toContain('This is page')
    const words: unknown[] = run('text', scan, '--json')
      .stdout.trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(words).toMatchObject([
      { page: 1, pageCount: 2, lines: [] },
      { page: 2, pageCount: 2, lines: [] },
    ])

    const choice = 'Choose any page with --page starting at 1 or a figure with --dataset starting'
    expect(run('convert', scan, join(dir, 'a.png'))).toMatchObject({
      status: 2,
      stdout: expect.stringContaining(choice),
    })
    expect(run('compare', picture, scan).stderr).toContain(choice)

    const located = run('locate', picture, scan)
    expect(located.status).toBe(1)
    expect(located.stderr).toContain(`purejsimage convert '${scan}' NEW.png and --page N`)
    expect(located.stderr).toContain('purejsimage copies FOLDER --of PICTURE')
    expect(located.stderr).not.toContain('Choose')
    const saved = join(dir, 'page.png')
    expect(run('convert', scan, saved, '--page', '1').status).toBe(0)
    expect(run('locate', picture, saved).status).toBe(0)

    const next = `purejsimage view ${letter} --page 1.`
    expect(run('inspect', letter).stdout).toContain(next)
    expect(run('extract', letter, '--output', join(dir, 'a.npy')).stderr).toContain(next)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('does not borrow a different letter from the same byte in a supplied font', async () => {
  const input = pageFile(
    'BT /F 10 Tf 10 80 Td (A) Tj ET',
    '/Font<</F<</Subtype/Type1/BaseFont/Courier/Encoding<</Differences[65 /Z]>>>>>>',
  )
  // The supplied face has A but no Z.
  const paper = await openPdfPages(input, { fonts: { Courier: textFontFixture() } })
  try {
    expect((await paper.text(1)).lines.flat()[0]?.[0]).toBe('Z')
    expect((await paper.draw(1)).notes[0]?.kind).toBe('Font Courier replaced')
  } finally {
    paper.close()
  }
})

it('keeps Courier advances when a supplied font is wider', async () => {
  const input = pageFile(
    'BT /F 10 Tf 10 80 Td (AAA) Tj ET',
    '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>',
  )
  const paper = await openPdfPages(input, { fonts: { Courier: textFontFixture() } })
  try {
    expect((await paper.text(1, { scale: 4 })).lines.flat()).toEqual([['AAA', 40, 48, 72, 40]])
  } finally {
    paper.close()
  }
})

it('uses the codes of a supplied symbol font without Unicode', async () => {
  const symbols = textFontFixture({ cmap: 4 })
  // Encoding 0 of platform 3 marks a symbol font.
  symbols[tableOffset(symbols, 'cmap') + 7] = 0
  const input = pageFile(
    'BT /F 10 Tf 10 80 Td (A) Tj ET',
    '/Font<</F<</Subtype/TrueType/BaseFont/Wingdings/FontDescriptor<</Flags 4>>>>>>',
  )
  const paper = await openPdfPages(input, { fonts: { Wingdings: symbols } })
  try {
    expect((await paper.draw(1)).notes).toEqual([])
  } finally {
    paper.close()
  }
})
