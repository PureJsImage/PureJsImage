import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { allCodecs } from '../src/codec-entries/all.ts'
import { convert, createImageLibrary, inspect, openImage, openView } from '../src/index.ts'
import { selectionCommand } from '../src/inspect/action-cli.ts'
import { preview } from '../src/inspect/index.ts'
import { dicomTag } from '../src/scientific/formats/dicom/constants.ts'
import { viewCommand } from '../src/view/cli.ts'
import {
  type DicomWriteElement,
  dicomDecimalBytes,
  dicomIdentityElements,
  dicomMonochromePixelElements,
  dicomTextBytes,
  dicomUInt16Bytes,
  writeDicomPart10,
} from './dicom/part10-writer.ts'

const folder = 'tests/fixtures/dicom/display'
const file = (name: string) => new Uint8Array(readFileSync(`${folder}/${name}.dcm`))
const saved: unknown = JSON.parse(readFileSync(`${folder}/pydicom.json`, 'utf8'))
const library = createImageLibrary(allCodecs)

/** What pydicom shows, written by tests/fixtures/dicom/make-display.py. */
function pydicom(name: string): Uint8Array {
  const text: unknown = saved && typeof saved === 'object' ? Object(saved)[name] : undefined
  if (typeof text !== 'string') throw new Error(`pydicom.json has no ${name}`)
  return new Uint8Array(Buffer.from(text, 'base64'))
}

const rows = 10
const columns = 18

const withoutAlpha = (samples: Uint8Array | Uint8ClampedArray) =>
  Uint8Array.from(samples.filter((_, i) => i % 4 < 3))

/** The colors of a picture. An enlarged one gives the middle of the block of each pixel. */
async function colorsOf(bytes: Uint8Array | undefined, across = columns, down = rows) {
  if (!bytes) throw new Error('There is no picture')
  const { data, width } = await (await library.open(bytes)).toRaw({ format: 'rgba8' })
  if (!(data instanceof Uint8Array)) throw new Error('These samples have another type')
  const colors = withoutAlpha(data)
  const factor = width / across
  const at = (index: number) => Math.floor((index + 0.5) * factor)
  return Uint8Array.from(
    { length: 3 * down * across },
    (_, i) =>
      colors[
        3 * (at(Math.floor(i / 3 / across)) * width + at(Math.floor(i / 3) % across)) + (i % 3)
      ] ?? 0,
  )
}

/** The largest difference to pydicom, which gives one number for a gray pixel. */
function worst(colors: Uint8Array, shown: Uint8Array) {
  const each = colors.length / shown.length
  expect([1, 3]).toContain(each)
  let most = 0
  for (let i = 0; i < colors.length; i++)
    most = Math.max(most, Math.abs((colors[i] ?? 0) - (shown[Math.floor(i / each)] ?? 0)))
  return most
}

/** The same picture from each function that shows a file without steps. */
async function pictures(
  bytes: Uint8Array,
  at?: { readonly frame: number },
  more: { readonly stored?: true } = {},
) {
  const choice = { ...(at ? { at } : {}), ...more }
  const converted = await convert(bytes, { format: 'png', ...choice })
  const small = await preview(bytes, { width: 100, height: 100, ...choice })
  const view = await openView(bytes, choice)
  await view.close()
  return { converted, small, view }
}

/** The file with other bytes in place of a text of the same length. */
function changed(name: string, from: string, to: string) {
  const text = Buffer.from(file(name)).toString('latin1')
  expect(from.length).toBe(to.length)
  expect(text.split(from)).toHaveLength(2)
  return new Uint8Array(Buffer.from(text.replace(from, to), 'latin1'))
}

const private_ = /Doe|Jane|SECRET/u

describe('Color tables of DICOM', () => {
  it.each([
    ['palette', 1],
    ['palette-deep', 2],
    ['palette-segments', 1],
    ['palette-segments-deep', 1],
  ])('shows %s as pydicom does', async (name, frames) => {
    const all = pydicom(name)
    const length = all.length / frames
    for (let frame = 0; frame < frames; frame++) {
      const shown = all.subarray(frame * length, (frame + 1) * length)
      const at = frames > 1 ? { frame } : undefined
      const { converted, small, view } = await pictures(file(name), at)
      expect(converted.kind).toBe('color')
      expect(converted.report).toContain('These are the colors of the table.')
      expect(small.display?.method).toBe('rgb')
      for (const { bytes } of [converted, small, view.overview])
        expect(worst(await colorsOf(bytes), shown)).toBe(0)
    }
  })

  it('gives the positions to programs, and the colors when they are asked for', async () => {
    const positions = Array.from({ length: 180 }, (_, i) => 14 * Math.floor(i / 18) + 5 * (i % 18))
    const plain = await openImage(file('palette')).pixels()
    expect(plain.components).toHaveLength(1)
    expect(Buffer.compare(Buffer.from(positions), Buffer.from(plain.data.buffer))).toBe(0)
    expect(plain.report).toContain('Set "kind" to "color"')
    const colors = await openImage(file('palette'), { kind: 'color' }).pixels({ type: 'uint8' })
    expect(colors.components.map(({ id }) => id)).toEqual(['red', 'green', 'blue'])
    expect(Buffer.compare(colors.data, pydicom('palette'))).toBe(0)
  })

  it('shows positions when a request is about numbers', async () => {
    for (const choice of [{ stored: true }, { range: [0, 255] as const }, { component: 0 }]) {
      const { kind, bytes } = await convert(file('palette'), { format: 'png', ...choice })
      expect(kind).toBe('values')
      const [red, green, blue] = (await colorsOf(bytes)).subarray(3 * 40)
      expect([green, blue]).toEqual([red, red])
    }
  })

  it('shows the colors in tiles of a view without steps', async () => {
    const view = await openImage(file('palette')).view()
    const { rgba } = await view.tile({ level: 0, x: 0, y: 0 })
    await view.close()
    expect(Buffer.compare(withoutAlpha(rgba), pydicom('palette'))).toBe(0)
  })

  it('says so when a table is damaged', async () => {
    const note = 'The color table of the file is missing or damaged.'
    const { converted, small, view } = await pictures(file('palette-damaged'))
    expect(converted.kind).toBe('values')
    expect(converted.report).toContain(note)
    expect(small.notes?.join()).toContain(note)
    expect(view.notes.join()).toContain(note)
  })

  it('refuses segments that write past the stated length or repeat themselves', async () => {
    // The length of the first segment, a repeat that starts at itself, and a line without entries.
    const cases: readonly (readonly [string, string])[] = [
      ['\0\x04\x09\x50\x1e\x07\x01\x65', '\0\xff\x09\x50\x1e\x07\x01\x65'],
      ['\x02\x02\0\0\0\0', '\x02\x02\x09\0\0\0'],
      ['\x02\x02\0\0\0\0', '\x02\xff\0\0\0\0'],
      ['\x01\x65\x9d', '\x01\0\x9d'],
    ]
    for (const [from, to] of cases) {
      const { report } = await convert(changed('palette-segments', from, to), { format: 'png' })
      expect(report).toContain('missing or damaged')
    }
  })
})

describe('Windows of DICOM', () => {
  const cases = [
    ['window', 0, 'the first of 2 windows of the file, with center 40 and width 400.'],
    ['window-white', 0, 'the first of 2 windows of the file, with center 40 and width 400.'],
    ['window-exact', 0, 'the window of the file, with center 12.5 and width 333.5.'],
    ['window-sigmoid', 0, 'with center -60 and width 350 and a sigmoid curve.'],
    ['window-sigmoid-white', 1, 'with center -60 and width 350 and a sigmoid curve.'],
    ['table', 0, 'The grays come from the lookup table of the file.'],
    ['values-table', 0, 'with center 30000 and width 40000. This picture uses the values from'],
  ] as const
  it.each(cases)('shows %s as pydicom does', async (name, most, text) => {
    const { converted, small, view } = await pictures(file(name))
    for (const { bytes } of [converted, small, view.overview])
      expect(worst(await colorsOf(bytes), pydicom(name))).toBeLessThanOrEqual(most)
    expect(converted.report).toContain(text)
    expect(converted.report).toMatch(/samples? lies? outside/u)
    expect(small.notes?.join()).toContain(text)
    expect(view.hidden).toContain(text)
    expect(converted.report + small.notes + view.hidden + view.notes).not.toMatch(private_)
  })

  it('keeps a window for each frame', async () => {
    const all = pydicom('frames')
    for (const [frame, center] of [0, 200, -100].entries()) {
      const { converted, small, view } = await pictures(file('frames'), { frame })
      for (const { bytes } of [converted, small, view.overview])
        expect(worst(await colorsOf(bytes), all.subarray(180 * frame, 180 * (frame + 1)))).toBe(0)
      expect(converted.report).toContain(`the window of this frame, with center ${center} and`)
    }
  })

  it('measures the range when it is asked to, as for a file without a window', async () => {
    // Other tags in place of the center and the width.
    const without = changed('window', '\x28\0\x50\x10DS', '\x28\0\x4e\x10DS')
    without.set([0x4f], Buffer.from(without).indexOf('\x28\0\x51\x10DS', 0, 'latin1') + 2)
    const measured = await convert(without, { format: 'png' })
    const auto = await convert(file('window'), { format: 'png', range: 'auto' })
    expect(measured.report).not.toContain('window')
    expect(auto.report).toBe(measured.report)
    expect(Buffer.compare(auto.bytes ?? Buffer.of(), measured.bytes ?? Buffer.of())).toBe(0)
    const view = await openView(file('window'), { range: 'auto' })
    const plain = await openView(without)
    expect(view.overview.range).toEqual(plain.overview.range)
    expect(view.hidden).not.toContain('window')
    await Promise.all([view.close(), plain.close()])
    const size = { width: 100, height: 100 }
    const small = await preview(file('window'), { ...size, range: 'auto' })
    expect(small.display).toMatchObject({ method: 'percentile', low: 1, high: 99 })
    expect(small.display).toEqual((await preview(without, size)).display)
  })

  it('takes --range auto in the commands', async () => {
    const out = mkdtempSync(join(tmpdir(), 'purejsimage-dicom-range-'))
    try {
      const { signal } = new AbortController()
      const input = `${folder}/window.dcm`
      const range = ['--range', 'auto', '--output']
      const plain = await viewCommand([input, '--output', join(out, 'window.png')], signal)
      expect(plain).toMatchObject({ range: [-160, 239] })
      const view = await viewCommand([input, ...range, join(out, 'view.png')], signal)
      expect(view).toMatchObject({ range: [-360, 430] })
      const small = [input, ...range, join(out, 'preview.png')]
      expect(await selectionCommand('preview', small, signal)).toMatchObject({
        display: { method: 'percentile', low: 1, high: 99 },
      })
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })

  it('does not change the numbers of programs', async () => {
    const { data } = await openImage(file('window')).pixels()
    const values = Array.from(
      { length: 180 },
      (_, i) => 40 * Math.floor(i / 18) + 30 * (i % 18) - 400,
    )
    expect(Array.from(data, Number).join()).toBe(values.join())
  })

  it('keeps the window for a smaller picture, and in the saved recipe', async () => {
    const chosen = {
      format: 'png',
      width: 9,
      region: { x: 2, y: 2, width: 14, height: 8 },
    } as const
    const picture = await convert(file('window'), chosen)
    const ranged = await convert(file('window'), { ...chosen, range: [-160, 239] })
    expect(Buffer.compare(picture.bytes ?? Buffer.of(), ranged.bytes ?? Buffer.of())).toBe(0)
    for (const name of ['window', 'window-sigmoid', 'window-white']) {
      const first = await convert(file(name), { format: 'png' })
      const again = await convert(file(name), first.recipe)
      expect(Buffer.compare(first.bytes ?? Buffer.of(), again.bytes ?? Buffer.of())).toBe(0)
    }
  })

  it('says so when a window or a table is damaged', async () => {
    const cases = [
      changed('window', '400.0\\900', '-40.0\\900'),
      changed('window-exact', 'LINEAR_EXACT', 'LINEAR_WRONG'),
      // 400 entries are stated as 65535.
      changed('table', 'SS\x06\0\x90\x01', 'SS\x06\0\xff\xff'),
    ]
    for (const bytes of cases) {
      const { report } = await convert(bytes, { format: 'png' })
      expect(report).toContain('The window of the file is damaged. Pictures do not use it.')
      expect(await inspect(bytes)).toMatchObject({ status: 'open' })
    }
  })
})

describe('DICOM files of 16-bit numbers in Implicit VR', () => {
  const short = (tag: number, ...values: number[]): DicomWriteElement => ({
    tag,
    vr: 'US',
    value: dicomUInt16Bytes(...values.map((value) => value & 0xffff)),
  })
  const words = (tag: number, ...values: number[]) =>
    ({ ...short(tag, ...values), vr: 'OW' }) as const
  const sequence = (tag: number, ...items: DicomWriteElement[][]): DicomWriteElement => ({
    tag,
    vr: 'SQ',
    items,
  })
  const decimal = (tag: number, value: number): DicomWriteElement => ({
    tag,
    vr: 'DS',
    value: dicomDecimalBytes(value),
  })
  const rescale = (slope: number, intercept: number) => [
    decimal(dicomTag.rescaleIntercept, intercept),
    decimal(dicomTag.rescaleSlope, slope),
  ]
  /** Four grays, the first one for the value `first`. */
  const grays = (first: number) =>
    sequence(dicomTag.voiLutSequence, [
      short(dicomTag.lutDescriptor, 4, first, 8),
      words(dicomTag.lutData, 10, 100, 200, 255),
    ])

  /** A file with one row in each frame. */
  function row(
    numbers: readonly number[],
    elements: readonly DicomWriteElement[],
    {
      frames = 1,
      ...more
    }: Partial<Parameters<typeof dicomMonochromePixelElements>[0]> & {
      readonly frames?: number
    } = {},
  ) {
    const columns = numbers.length / frames / (more.samplesPerPixel ?? 1)
    return writeDicomPart10({
      transferSyntax: 'implicit-vr-le',
      dataset: [
        ...dicomIdentityElements(),
        ...dicomMonochromePixelElements({ rows: 1, columns, bitsAllocated: 16, ...more }).filter(
          ({ tag }) => !elements.some((element) => element.tag === tag),
        ),
        { tag: dicomTag.numberOfFrames, vr: 'IS', value: dicomTextBytes(`${frames}`) } as const,
        ...elements,
        words(dicomTag.pixelData, ...numbers),
      ].sort((a, b) => a.tag - b.tag),
    })
  }

  /** The colors of each function, which must be equal, and the gray of each pixel. */
  async function shown(
    bytes: Uint8Array,
    columns: number,
    ...choice: [{ frame: number }?, { stored: true }?]
  ) {
    const { converted, small, view } = await pictures(bytes, ...choice)
    const [colors = [], ...others] = await Promise.all(
      [converted, small, view.overview].map(async ({ bytes }) => [
        ...(await colorsOf(bytes, columns, 1)),
      ]),
    )
    for (const other of others) expect(other).toEqual(colors)
    return { colors, grays: colors.filter((_, i) => i % 3 === 0), converted }
  }

  it('shows 12-bit color with white as white, and keeps the numbers', async () => {
    const numbers = [4095, 0, 2048, 0, 4095, 1024]
    const color = [
      { tag: dicomTag.photometricInterpretation, vr: 'CS', value: dicomTextBytes('RGB') } as const,
      short(dicomTag.planarConfiguration, 0),
    ]
    const bytes = row(numbers, color, { samplesPerPixel: 3, bitsStored: 12 })
    expect((await shown(bytes, 2)).colors).toEqual([255, 0, 128, 0, 255, 64])
    expect(Array.from((await openImage(bytes).pixels()).data, Number)).toEqual(numbers)
  })

  it('shows a palette that states 16 bits for its 8-bit colors', async () => {
    const table = (entry: number, color: number, ...values: number[]) => [
      short(entry, 3, 0, 16),
      words(color, ...values),
    ]
    const bytes = row(
      [0, 1, 2],
      [
        {
          tag: dicomTag.photometricInterpretation,
          vr: 'CS',
          value: dicomTextBytes('PALETTE COLOR'),
        },
        ...table(dicomTag.redPaletteDescriptor, dicomTag.redPaletteData, 255, 0, 9),
        ...table(dicomTag.greenPaletteDescriptor, dicomTag.greenPaletteData, 0, 200, 9),
        ...table(dicomTag.bluePaletteDescriptor, dicomTag.bluePaletteData, 0, 0, 9),
      ],
    )
    expect((await shown(bytes, 3)).colors).toEqual([255, 0, 0, 0, 200, 0, 9, 9, 9])
  })

  it('counts the first value of a lookup table with a sign when values can be below 0', async () => {
    const all = [10, 100, 200, 255]
    // The rescale makes values from -1024 on, and the numbers have no sign.
    const below = row([1014, 1015, 1016, 1017], [...rescale(1, -1024), grays(-10)])
    expect((await shown(below, 4)).grays).toEqual(all)
    // The other way round, numbers with a sign become values from 0 to 65535.
    const above = row([7232, 7233, 7234, 7235], [...rescale(1, 32768), grays(40000)], {
      signed: true,
    })
    expect((await shown(above, 4)).grays).toEqual(all)
    const plain = row([40000, 40001, 40002, 40003], [grays(40000)])
    expect((await shown(plain, 4)).grays).toEqual(all)
  })

  it('takes the rescale of each frame for a lookup table that all frames share', async () => {
    const transform = (intercept: number) => [
      sequence(dicomTag.pixelValueTransformationSequence, rescale(1, intercept)),
    ]
    const bytes = row(
      [1014, 1015, 1016, 1017, 65526, 65527, 65528, 65529],
      [
        sequence(dicomTag.sharedFunctionalGroupsSequence, [
          sequence(dicomTag.frameVoiLutSequence, [grays(-10)]),
        ]),
        sequence(dicomTag.perFrameFunctionalGroupsSequence, transform(-1024), transform(0)),
      ],
      { frames: 2 },
    )
    for (const frame of [0, 1])
      expect((await shown(bytes, 4, { frame })).grays).toEqual([10, 100, 200, 255])
  })

  it.each([
    ['without a window', []],
    ['with a window', [decimal(dicomTag.windowCenter, -40), decimal(dicomTag.windowWidth, 41)]],
  ])('shows stored numbers from low to high when values fall, %s', async (_, window) => {
    const bytes = row([0, 20, 40, 60, 80, 100], [...rescale(-1, 0), ...window])
    const { grays, converted } = await shown(bytes, 6, undefined, { stored: true })
    expect(grays).toEqual([0, 51, 102, 153, 204, 255])
    expect(converted.report).toContain('Values from 0 to 100 are shown as black to white.')
    const values = window.length ? [255, 255, 131, 3, 0, 0] : [255, 204, 153, 102, 51, 0]
    expect((await shown(bytes, 6)).grays).toEqual(values)
  })
})

it('opens a file that starts with an old TIFF header', async () => {
  const bytes = new Uint8Array(readFileSync('tests/fixtures/dicom/synthetic-explicit-le.dcm'))
  // Little-endian TIFF with a directory far behind the end of the file, as in many MR files.
  bytes.set([0x49, 0x49, 0x2a, 0, 0xe8, 5, 8, 0])
  for (const input of [bytes, new File([bytes], 'scan'), new File([bytes], 'scan.tif')])
    expect(await inspect(input)).toMatchObject({
      status: 'open',
      reader: { id: 'purejsimage/dicom' },
    })
  // Without the DICOM mark it is a TIFF that was cut off.
  bytes.fill(0, 128, 132)
  expect(await inspect(bytes)).toMatchObject({
    status: 'malformed',
    message: expect.stringContaining('cut off'),
  })
})
