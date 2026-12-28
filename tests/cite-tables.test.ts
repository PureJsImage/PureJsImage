import { describe, expect, it } from 'vitest'
import { type Citation, type CiteAnswer, type CiteOptions, cite } from '../src/cite/node.ts'
import { openImage } from '../src/index.ts'
import { asianSheet, sheet, sheetOnPicture, type Written } from './helpers/cite.ts'

const textOf = (citation: Citation | undefined, role: string) =>
  citation?.regions.filter((part) => part.role === role).map(({ text }) => text) ?? []
/** The row label, the headings and the notes of the best place. */
const read = ({ citations: [first] }: CiteAnswer) => ({
  row: textOf(first, 'label').join(' '),
  headings: textOf(first, 'heading'),
})
/** The font of these files is not embedded, which is always said. */
const notesOf = ({ citations: [first] }: CiteAnswer) =>
  first?.notes.filter((note) => !note.startsWith('The file omits the font')) ?? []
const noteOf = (answer: CiteAnswer) => notesOf(answer).join(' ')
const noLines = 'no lines are drawn around its cells'
const find = (file: Uint8Array, value: string, more: CiteOptions = {}) =>
  cite(file, { find: value, ...more })

/** Rows of cells at given places, with 20 points between the rows. */
const rows = (top: number, columns: readonly number[], cells: readonly (readonly string[])[]) =>
  cells.flatMap((row, i) =>
    row.flatMap((text, j): Written[] => (text ? [[text, columns[j] ?? 0, top - 20 * i]] : [])),
  )
const line = (x: number, y: number, right: number, top: number) => `${x} ${y} m ${right} ${top} l S`

describe('find a value', () => {
  const text = sheet([
    ['The output was 23.41 W and 1,250 hours, or 1 250 h.', 72, 700],
    ['The gain fell by \\2263.5 dB in the measure\\255', 72, 680],
    ['ment of June, not by 123.45 dB.', 72, 660],
  ])

  it('never takes a part of a longer number', async () => {
    for (const value of ['23.4', '3.41', '23.45', '250 hours'])
      expect([value, (await find(text, value)).found]).toEqual([value, 'no'])
    const { reason } = await find(text, '23.4')
    expect(reason).toBe(
      '"23.4" is not in the words of page 1. Longer words contain it: "23.41", "123.45". They were not taken.',
    )
  })

  it('finds other forms of the same words and names them', async () => {
    const exact = await find(text, '23.41 W')
    expect([exact.found, notesOf(exact)]).toEqual(['yes', []])
    const grouped = await find(text, '1250 hours')
    expect(grouped.found).toBe('yes')
    expect(notesOf(grouped)[0]).toContain('the file says "1,250 hours')
    const signed = await find(text, '-3.5 dB')
    expect([signed.found, signed.citations[0]?.regions[0]?.text]).toEqual(['yes', '–3.5 dB'])
    const split = await find(text, 'measurement of June')
    expect(split.found).toBe('yes')
    expect(textOf(split.citations[0], 'place')).toHaveLength(2)
  })

  it('does not take a number with another sign for the same', async () => {
    expect(await find(text, '3.5 dB')).toMatchObject({
      found: 'unclear',
      reason: expect.stringContaining('can mean something else'),
    })
  })

  it.each([
    // Another number, or a longer one.
    ['38', '-.38', 'no'],
    ['38', '.38', 'no'],
    ['38', '\\(.38\\)', 'no'],
    ['38', '- .38', 'no'],
    ['234', "1'234", 'no'],
    ['12', "12'500", 'no'],
    ['.38', '10.38', 'no'],
    ['23.41', '23.4\\271', 'no'],
    ['-45', '23-45', 'no'],
    ['-19', 'COVID-19', 'no'],
    ['.38', '12.38', 'no'],
    ['-7', '4e-7', 'no'],
    // The number is a part of something, or has a sign.
    ['.38', '-.38', 'unclear'],
    ['.38', '-0.38', 'unclear'],
    ['38', '12:38', 'unclear'],
    ['1,234', '\\(1,234\\)', 'unclear'],
    ['55', '$\\(55\\)', 'unclear'],
    ['66', '-$66', 'unclear'],
    ['66', '- $ 66', 'unclear'],
    ['1.2', '1.2 E+03', 'unclear'],
    ['1.2', '1.2 x 10^3', 'unclear'],
    ['1.2', '1.2 \\327 103', 'yes'],
    ['1', '1/2', 'unclear'],
    ['345', '12_345', 'unclear'],
    // Another unit, but not another way to write the same one.
    ['5 mW', '5 MW', 'unclear'],
    ['5 khz', '5 kHz', 'yes'],
    ['5 mhz', '5 MHz', 'yes'],
    ['0.38', '0\\26738', 'yes'],
    ['12', '12/38', 'unclear'],
    ['12', '12-38', 'unclear'],
    ['10', '10\\262', 'unclear'],
    // The point belongs to the text.
    ['38', 'No.38', 'yes'],
    ['38', '....38', 'yes'],
    ['.38', '0.38', 'yes'],
    ['1234', "1'234", 'yes'],
    ['38', '$38.', 'yes'],
    // The groups of one long number, and a year before another number.
    ['234 567', '1 234 567', 'no'],
    ['567', '1 234 567', 'no'],
    ['1234567', '1 234 567', 'yes'],
    ['1,234,567', '1 234 567', 'yes'],
    ['1 234 567', '1234567', 'yes'],
    ['2023', 'In 2023 100 people came', 'yes'],
    // Losses, also with the currency or a bracket on its own.
    ['23.4', '$ \\(23.4\\)', 'unclear'],
    ['23.4', '\\(23.4 \\)', 'unclear'],
    ['23.4', 'Net loss was $\\(23.4\\) million', 'unclear'],
    ['23.4', 'a mean \\(23.4\\) was', 'yes'],
    // The rest of a unit, a range, a mixed number or an amount.
    ['5 m', '5 m/s', 'unclear'],
    ['5 mg', '5 mg/L', 'unclear'],
    ['5 kg', '5 kg/11 lb', 'yes'],
    ['23', '23...45', 'unclear'],
    ['45', '23...45', 'unclear'],
    ['23', '23~45', 'unclear'],
    ['5', '5 1/2 in', 'unclear'],
    ['5', '5 \\275 in', 'unclear'],
    ['5', '$5M', 'unclear'],
    ['$5m', '$5M', 'yes'],
    ['5 mL', '5 ml', 'yes'],
    ['5 MB', '5 Mb', 'unclear'],
    ['.5', 'No.5', 'no'],
  ])('looks for %s where the file says %s: %s', async (value, stored, found) => {
    const page = sheet([
      ['Loss', 72, 700],
      [stored, 200, 700],
    ])
    expect((await find(page, value)).found).toBe(found)
  })

  it('says that a limit kept it from reading, and not that there are no words', async () => {
    const answer = await cite(text, { find: '23.41', limits: { maxPixels: 1_000_000 } })
    expect(answer).toMatchObject({ found: 'unclear', pagesNotRead: [1], pagesWithoutWords: [] })
    expect(answer.reason).toContain('could not be read. A limit stopped it.')
  })
})

describe('the row and the headings of a value', () => {
  const columns = [72, 200, 300, 400]
  const units = columns
    .slice(1)
    .map((x, i): Written => [['\\(W\\)', '\\(dB\\)', '\\(kg\\)'][i] ?? '', x, 709])
  const cells = [
    ['Mode', 'Power', 'Noise', 'Mass'],
    ['Low', '17.9', '31.2', '4.1'],
    ['Medium', '21.5', '38.0', '4.1'],
    ['High', '23.4', '44.7', '4.3'],
  ]
  const [head = [], ...body] = cells
  const table = [...rows(720, columns, [head]), ...units, ...rows(690, columns, body)]

  it('reads a table without lines, with headings of two lines', async () => {
    const answer = await find(sheet(table), '38.0')
    expect(read(answer)).toEqual({ row: 'Medium', headings: ['Noise (dB)'] })
    expect(noteOf(answer)).toMatch(/^The names for this row and column are not sure: no lines are/u)
  })

  it('reads drawn cells, a heading over two columns and a cell with two lines', async () => {
    const lines = [
      ...[60, 180, 290, 390, 480].map((x) => line(x, 600, x, x === 390 ? 700 : 720)),
      ...[720, 680, 640, 600].map((y) => line(60, y, 480, y)),
      line(290, 700, 480, 700),
    ]
    const words: Written[] = [
      ['Site', 66, 696],
      ['Depth \\(m\\)', 186, 696],
      ['Water level \\(m\\)', 340, 706],
      ['Spring', 296, 686],
      ['Autumn', 396, 686],
      ['Old mill at', 66, 664],
      ['the river', 66, 650],
      ['12.5', 186, 657],
      ['3.41', 296, 657],
      ['2.86', 396, 657],
      ['Bridge', 66, 616],
      ['8.0', 186, 616],
      ['1.75', 296, 616],
      ['1.22', 396, 616],
    ]
    const file = sheet(words, lines.join(' '))
    const mill = 'Old mill at the river'
    expect(read(await find(file, '2.86'))).toEqual({
      row: mill,
      headings: ['Water level (m)', 'Autumn'],
    })
    expect(read(await find(file, '12.5'))).toEqual({ row: mill, headings: ['Depth (m)'] })
  })

  it('keeps tables side by side apart, and finds headings again after a break', async () => {
    const left = [72, 140, 200]
    const right = [340, 420, 480]
    const small = (name: string, from: number) => [
      ['Run', name, 'Loss'],
      ...[1, 2, 3].map((i) => [`${from + i}`, `${from + i}.25`, `0.${from + i}`]),
    ]
    const file = sheet([
      ...rows(700, left, small('Gain', 40)),
      ...rows(700, right, small('Heat', 60)),
    ])
    expect(read(await find(file, '62.25'))).toEqual({ row: '62', headings: ['Heat'] })
    expect(read(await find(file, '42.25'))).toEqual({ row: '42', headings: ['Gain'] })
    const [names = [], ...runs] = small('Gain', 10)
    const broken = sheet(
      rows(700, left, [names, ...runs, names, ['14', '14.25', '0.14'], ['15', '15.25', '0.15']]),
    )
    expect(read(await find(broken, '15.25'))).toEqual({ row: '15', headings: ['Gain'] })
  })

  it('says when the name of a row is a number', async () => {
    const table = (first: readonly string[]) =>
      sheet(
        rows(
          700,
          [72, 160, 240],
          [['Cu', 'Mo', 'Sn'], ...first.map((name, i) => [name, `${i + 4}.5`, `${i + 60}`])],
        ),
      )
    const reason = 'the name of the row is a number'
    expect(noteOf(await find(table(['10', '1,000', '20,000']), '5.5'))).toContain(reason)
    expect(noteOf(await find(table(['Rock', 'Clay', 'Sand']), '5.5'))).not.toContain(reason)
  })

  it('takes the first row of two drawn columns for headings when numbers stand below it', async () => {
    const drawn = (cells: readonly (readonly string[])[]) =>
      sheet(
        rows(706, [66, 206], cells),
        [
          ...[60, 200, 340].map((x) => line(x, 640, x, 720)),
          ...[720, 700, 680, 660, 640].map((y) => line(60, y, 340, y)),
        ].join(' '),
      )
    const runs = await find(
      drawn([
        ['Run', 'Interval'],
        ['1', '868'],
        ['2', '888'],
        ['3', '686'],
      ]),
      '888',
    )
    expect(read(runs)).toEqual({ row: '2', headings: ['Interval'] })
    expect(noteOf(runs)).toContain('nothing marks the headings')
    const form = await find(
      drawn([
        ['Maker', 'Acme'],
        ['Model', 'X-20'],
        ['Mass', '251'],
        ['Colour', 'Red'],
      ]),
      '251',
    )
    expect(read(form)).toEqual({ row: 'Mass', headings: [] })
  })

  it('reads a turned page and gives an upright picture', async () => {
    const upright = await find(sheet(table), '44.7')
    const turned = await find(sheet(table, '', '/Rotate 90'), '44.7')
    expect(read(turned)).toEqual({ row: 'High', headings: ['Noise (dB)'] })
    expect(turned.citations[0]?.turn).toBeTruthy()
    const [one, two] = [upright.picture, turned.picture]
    if (!one || !two) throw new Error('No picture')
    expect(Math.abs(one.width / one.height - two.width / two.height)).toBeLessThan(0.5)
  })

  it('leaves out headings that nothing ties to the value', async () => {
    const drawing = sheet([
      ['NOTES: REMOVE ALL BURRS', 180, 740],
      ['72.5', 205, 610],
      ['SCALE 2:1', 420, 420],
    ])
    expect(read(await find(drawing, '72.5')).headings).toEqual([])
    const form = sheet([
      ['Statement of the maker', 180, 720],
      ['Serial number:', 72, 690],
      ['88214', 200, 690],
      ['Inspected on:', 72, 670],
      ['12 May', 200, 670],
    ])
    expect(read(await find(form, '88214'))).toEqual({ row: 'Serial number:', headings: [] })
  })
})

describe('tables that are easy to misread', () => {
  it('does not give the heading of an empty column to the next one', async () => {
    const file = sheet(
      rows(
        700,
        [72, 200, 300, 400],
        [
          ['Item', '2022', '2023', '2024'],
          ['Pumps', '1.1', '', '1.3'],
          ['Fans', '2.1', '', '2.3'],
          ['Belts', '4.1', '', '4.3'],
        ],
      ),
    )
    expect(read(await find(file, '2.3'))).toEqual({ row: 'Fans', headings: ['2024'] })
  })

  it('takes the name right before a value when drawn rows have two pairs', async () => {
    const lines = [
      ...[50, 150, 250, 350, 450].map((x) => line(x, 652, x, 715)),
      ...[715, 692, 672, 652].map((y) => line(50, y, 450, y)),
    ].join(' ')
    const cells = [
      ['Rated voltage', '230 V', 'Net weight', '4.4 kg'],
      ['Rated current', '3.3 A', 'Height', '55 mm'],
      ['Rated power', '660 W', 'Width', '77 mm'],
    ]
    const file = sheet(rows(700, [60, 160, 260, 360], cells), lines)
    expect(read(await find(file, '4.4')).row).toBe('Net weight')
    expect(read(await find(file, '3.3')).row).toBe('Rated current')
    expect((await find(file, '55 mm', { near: 'height' })).found).toBe('yes')
    expect((await find(file, '55 mm', { near: 'rated current' })).found).toBe('unclear')
    const prices = [
      ['Name', 'Price', 'Name', 'Price'],
      ['Screw', '2.2', 'Gear', '5.5'],
      ['Nut', '3.1', 'Belt', '6.5'],
    ]
    const list = sheet(rows(700, [60, 160, 260, 360], prices), lines)
    expect(read(await find(list, '5.5'))).toEqual({ row: 'Gear', headings: ['Price'] })
    // A column of words with a heading of its own is a part of the row.
    const parts = [
      ['Part', 'Count', 'Maker', 'Price'],
      ['Screw', '12', 'Alpha', '5.5'],
      ['Nut', '31', 'Beta', '6.5'],
    ]
    expect(read(await find(sheet(rows(700, [60, 160, 260, 360], parts), lines), '5.5')).row).toBe(
      'Screw',
    )
  })
})

describe('tables of real reports', () => {
  it('names the row with the answer beside the name of a group', async () => {
    const file = sheet(
      rows(
        700,
        [72, 170, 260, 340],
        [
          ['Question', 'Answer', 'Count', 'Mean'],
          ['Work', 'Yes', '89', '70.79'],
          ['', 'No', '111', '74.22'],
          ['Children', 'Yes', '122', '71.05'],
          ['', 'No', '78', '75.31'],
        ],
      ),
    )
    expect(read(await find(file, '74.22'))).toEqual({ row: 'Work No', headings: ['Mean'] })
    expect(read(await find(file, '122'))).toEqual({ row: 'Children Yes', headings: ['Count'] })
  })

  it('keeps a heading over all columns apart from the caption', async () => {
    const file = sheet([
      ['Table 1. Comparison of both methods', 72, 725],
      ['Antenna 1', 290, 712],
      ...rows(
        695,
        [72, 200, 300, 400],
        [
          ['Mode', 'Power', 'Noise', 'Mass'],
          ['Low', '17.9', '31.2', '4.1'],
          ['High', '23.4', '44.7', '4.3'],
        ],
      ),
    ])
    const answer = await find(file, '44.7')
    expect(read(answer)).toEqual({ row: 'High', headings: ['Antenna 1', 'Noise'] })
    expect(textOf(answer.citations[0], 'title')).toEqual(['Table 1. Comparison of both methods'])
  })

  it('parts two tables whose headings are the same and have none for the names', async () => {
    const left = ['Coal', 'Shale', 'Coal', 'Bone', 'Shale']
    const right = ['Sandstone', 'Bony coal', 'Sandstone', 'Coal', 'Shale and coal']
    const file = sheet(
      rows(
        700,
        [72, 200, 240, 280, 410, 450],
        [
          ['', 'Ft.', 'in.', '', 'Ft.', 'in.'],
          ...left.map((name, i) => [
            name,
            `${i + 2}`,
            `${i + 4}`,
            right[i] ?? '',
            `${i + 13}`,
            '1',
          ]),
        ],
      ),
    )
    expect(read(await find(file, '15'))).toEqual({ row: 'Sandstone', headings: ['Ft.'] })
    expect(read(await find(file, '8'))).toEqual({ row: 'Shale', headings: ['in.'] })
  })

  it('follows the columns of a long table over a wider gap', async () => {
    const cells = Array.from({ length: 12 }, (_, i) => [`${i + 41}`, `${i + 60}.25`, `0.${i + 11}`])
    const file = sheet([
      ...rows(730, [72, 160, 250], [['Run', 'Gain', 'Loss'], ...cells.slice(0, 4)]),
      ...rows(610, [72, 160, 250], cells.slice(4, 8)),
      ...rows(510, [72, 160, 250], cells.slice(8)),
    ])
    expect(read(await find(file, '70.25'))).toEqual({ row: '51', headings: ['Gain'] })
  })

  it('says that words run up over a narrow column', async () => {
    const turned = (text: string, x: number) => `/F 10 Tf 0 1 -1 0 ${x} 712 Tm (${text}) Tj`
    const file = sheet(
      rows(
        700,
        [72, 200, 240, 280],
        [
          ['Version', '0.6', '0.9', '1.0'],
          ['Search', 'LS', 'TR', 'LS'],
          ['Pages', '114', '115', '127'],
        ],
      ),
      `BT ${turned('Nelder-Mead', 211)} ${turned('Powell', 251)} ${turned('Newton-CG', 291)} ET`,
    )
    const answer = await find(file, '115')
    expect(read(answer).row).toBe('Pages')
    expect(noteOf(answer)).toContain('words that run up or down stand above the value')
  })

  it('parts a name from its number at the dots between them', async () => {
    const dots = Array.from({ length: 24 }, () => '.').join(' ')
    const file = sheet([
      ...['Install the unit', 'Clean the filter', 'Replace the lamp'].flatMap(
        (name, i): Written[] => [
          [`${i + 1}. ${name} ${dots}`, 72, 700 - 16 * i],
          [`${12 + 7 * i}`, 330, 700 - 16 * i],
        ],
      ),
    ])
    expect(read(await find(file, '19')).row).toBe('2. Clean the filter')
  })

  it('takes a whole entry of a contents page, and no heading from another entry', async () => {
    const dots = (from: number, y: number) =>
      Array.from({ length: 10 }, (_, i): Written => ['.', from + 12 * i, y])
    const file = sheet([
      ['Read this first', 72, 700],
      ...dots(170, 700),
      ['iii', 330, 700],
      ['3.1', 72, 684],
      ['What to do when the pump', 110, 684],
      ['does not start', 110, 670],
      ...dots(200, 670),
      ['12', 330, 670],
      ['3.2', 72, 654],
      ['Noise', 110, 654],
      ...dots(170, 654),
      ['17', 330, 654],
    ])
    expect(read(await find(file, '17'))).toMatchObject({ row: '3.2 Noise', headings: [] })
    expect(read(await find(file, '12')).row).toContain('What to do when the pump does not start')
  })

  it('does not take a row of words below numbers for headings', async () => {
    const row = (name: string, y: number, ...values: string[]): Written[] => [
      [name, 72, y],
      ...values.map((value, i): Written => [value, 200 + 70 * i, y]),
    ]
    const file = sheet([
      ...row('Channel', 700, '1', '6', '11'),
      ...row('Frequency (MHz)', 684, '2412', '2437', '2462'),
      ...row('Scan type', 668, 'Active', 'Active', 'Passive'),
      ...row('Channel', 652, '36', '40', '44'),
      ...row('Frequency (MHz)', 636, '5180', '5200', '5220'),
      ...row('Scan type', 620, 'Passive', 'Passive', 'Active'),
    ])
    const answer = await find(file, '5200')
    expect(read(answer)).toMatchObject({ row: 'Frequency (MHz)', headings: [] })
    expect(noteOf(answer)).toContain('no heading was found')
  })

  it('takes numbers below a wide heading for headings', async () => {
    const xs = [60, 180, 240, 300, 360]
    const lines = [
      line(180, 700, 360, 700),
      ...[720, 680, 660, 640].map((y) => line(60, y, 360, y)),
      ...xs.map((x) => line(x, 640, x, x === 60 || x === 180 || x === 360 ? 720 : 700)),
    ]
    const row = (y: number, name: string, ...values: string[]): Written[] => [
      ...(name ? [[name, 66, y] satisfies Written] : []),
      ...values.map((value, i): Written => [value, 200 + 60 * i, y]),
    ]
    const file = sheet(
      [
        ['Power level \\(dBW\\)', 190, 706],
        ...row(686, '', '0', '1', '2'),
        ...row(666, 'Class I', '6', '2', '-2'),
        ...row(646, 'Class II', '3', '4', '-7'),
      ],
      lines.join(' '),
    )
    expect(read(await find(file, '-7'))).toEqual({
      row: 'Class II',
      headings: ['Power level (dBW)', '2'],
    })
    const names: Written[] = [
      ['Channel', 66, 700],
      ['Gain \\(dB\\)', 190, 706],
      ...row(686, '', 'Max', 'Min', 'Mean'),
      ...row(666, '2400', '-1.26', '-30.08', '-7.18'),
      ...row(646, '2450', '-0.76', '-36.56', '-7.48'),
    ]
    expect(read(await find(sheet(names, lines.join(' ')), '-0.76'))).toEqual({
      row: '2450',
      headings: ['Gain (dB)', 'Max'],
    })
  })

  it('reads rows that are named by equal steps', async () => {
    const file = sheet([
      ['Quality', 72, 700],
      ['Size \\(kB\\)', 200, 700],
      ['Difference', 320, 700],
      ...['41.0', '34.8', '26.0', '22.8', '19.2'].flatMap((size, i): Written[] => [
        [`${80 - 10 * i}`, 72, 680 - 16 * i],
        [size, 200, 680 - 16 * i],
        [`${1.4 + i / 5}`.slice(0, 3), 320, 680 - 16 * i],
      ]),
    ])
    expect(read(await find(file, '26.0'))).toEqual({ row: '60', headings: ['Size (kB)'] })
  })

  it('keeps a list of parts in two halves apart', async () => {
    const parts = ['Deck', 'Foam pad', 'Battery', 'Switch', 'Motor', 'Belt', 'Wheel', 'Truck']
    const file = sheet([
      ...[72, 300].flatMap((x): Written[] => [
        ['Part', x, 700],
        ['Description', x + 60, 700],
      ]),
      ...parts.flatMap((name, i): Written[] => [
        [`${i + 1}.`, i < 4 ? 72 : 300, 680 - 16 * (i % 4)],
        [name, i < 4 ? 132 : 360, 680 - 16 * (i % 4)],
      ]),
    ])
    expect(read(await find(file, '6.'))).toEqual({ row: '', headings: ['Part'] })
  })

  it('does not take the scale of a chart for names of rows', async () => {
    const file = sheet([
      ...['8,000', '6,000', '4,000', '2,000', '0'].map(
        (text, i): Written => [text, 72, 700 - 40 * i],
      ),
      ['6,954', 150, 660],
      ['5,694', 240, 660],
      ['3,120', 330, 620],
      ...['1998', '1999', '2000'].map((text, i): Written => [text, 150 + 90 * i, 520]),
    ])
    expect(read(await find(file, '5,694'))).toEqual({ row: '', headings: [] })
  })

  it('reads years, captions and upright names of Asian tables', async () => {
    const file = asianSheet(
      [
        ['\u8868 2', 72, 730],
        ['\u5e74', 104, 700],
        ...['93\u5e74', '94\u5e74', '95\u5e74'].map(
          (text, i): Written => [text, 200 + 80 * i, 700],
        ),
        ...['\u30a2', '\u30b8', '\u30a2'].map((text, i): Written => [text, 76, 680 - 20 * i]),
        ...rows(
          680,
          [104, 200, 280, 360],
          [
            ['\u97d3\u56fd', '675', '758', '798'],
            ['\u4e2d\u56fd', '734', '834', '890'],
            ['\u30bf\u30a4', '136', '450', '483'],
          ],
        ),
      ],
      [
        ...[715, 694, 632].map((y) => line(70, y, 420, y)),
        ...[70, 92, 190, 420].map((x) => line(x, 632, x, 715)),
      ].join(' '),
    )
    const answer = await find(file, '834', { near: '\u4e2d\u56fd' })
    expect([answer.found, read(answer).headings]).toEqual(['yes', ['94\u5e74']])
    expect(read(answer).row).toBe('\u30a2 \u30b8 \u30a2 \u4e2d\u56fd')
  })
})

describe('choose between places', () => {
  const file = sheet([
    ...rows(
      720,
      [72, 200],
      [
        ['Fan A', 'Power'],
        ['High', '23.4'],
        ['Low', '17.9'],
      ],
    ),
    ...rows(
      600,
      [72, 200],
      [
        ['Fan B', 'Power'],
        ['Medium', '23.4'],
        ['Low', '14.2'],
      ],
    ),
    ['In the test of March the fan took 14.2 W.', 72, 500],
  ])

  it('gives both places, and words that lead to one of them', async () => {
    const both = await find(file, '23.4')
    expect(both.found).toBe('unclear')
    expect(both.citations).toHaveLength(2)
    expect(both.reason).toContain('"High"')
    expect(both.reason).toContain('"Medium"')
    const one = await find(file, '23.4', { near: 'Medium' })
    expect([one.found, read(one).row]).toEqual(['yes', 'Medium'])
    const none = await find(file, '23.4', { near: 'voltage' })
    expect([none.found, none.citations.length]).toEqual(['unclear', 2])
  })

  it('takes a sentence for a value in running text', async () => {
    const { citations, found } = await find(file, '14.2', { near: 'test of March' })
    expect(found).toBe('yes')
    expect(textOf(citations[0], 'row')).toEqual(['In the test of March the fan took 14.2 W.'])
  })
})

describe('words of near that name another row or column', () => {
  const columns = [72, 200, 300, 400]
  const table = sheet(
    rows(700, columns, [
      ['Region', '2022', '2023', '2024'],
      ['North America', '10.1', '11.4', '12.0'],
      ['South America', '8.8', '9.1', '9.7'],
      ['Europe', '6.1', '6.2', '6.3'],
    ]),
  )

  it.each(['Europe', '2024', 'South America 2023', 'North America 2022'])(
    'does not confirm a value for %s when it belongs to another one',
    async (near) => {
      const { found, reason } = await find(table, '11.4', { near })
      expect(found).toBe('unclear')
      expect(reason).toContain('Other rows or columns of this table have')
    },
  )

  it.each(['North America', 'North America 2023', 'region north america in 2023'])(
    'confirms it for %s',
    async (near) => {
      expect((await find(table, '11.4', { near })).found).toBe('yes')
    },
  )

  it('takes a row named A for a name', async () => {
    const fans = sheet(
      rows(700, columns, [
        ['Fan', 'High power', 'Low power'],
        ['A', '23.4', '11.1'],
        ['B', '55.5', '23.4'],
      ]),
    )
    for (const near of ['fan A low power', 'fan a low power'])
      expect([near, (await find(fans, '23.4', { near })).found]).toEqual([near, 'unclear'])
    for (const near of ['fan A high power', 'fan a high power', 'A high'])
      expect([near, read(await find(fans, '23.4', { near })).row]).toEqual([near, 'A'])
    expect((await find(fans, '55.5', { near: 'fan A high power' })).found).toBe('unclear')
  })

  it('confirms a value for a question with more words', async () => {
    const accounts = sheet(
      rows(700, columns, [
        ['In millions', '2022', '2023'],
        ['Total revenue', '900', '950'],
        ['Cost of revenue', '300', '310'],
        ['Net income', '700', '812'],
        ['IT costs', '40', '41'],
        ['HR costs', '20', '22'],
      ]),
    )
    for (const [value, near, row] of [
      ['812', 'what is the total net income for the year 2023', 'Net income'],
      ['310', 'total cost of revenue 2023', 'Cost of revenue'],
      ['22', 'how much did it cost for HR in 2023', 'HR costs'],
    ] as const) {
      const answer = await find(accounts, value, { near })
      expect([near, answer.found, read(answer).row]).toEqual([near, 'yes', row])
    }
    for (const near of ['total revenue 2023', 'net income 2022', 'cost of revenue'])
      expect([near, (await find(accounts, '812', { near })).found]).toEqual([near, 'unclear'])
    const people = sheet(
      rows(700, columns, [
        ['Country', 'Total', 'Men', 'Women'],
        ['Norway', '9.2', '4.2', '5.2'],
        ['Sweden', '8.3', '4.3', '4.4'],
      ]),
    )
    expect((await find(people, '4.2', { near: 'total men Norway' })).found).toBe('yes')
    expect((await find(people, '4.2', { near: 'total Norway' })).found).toBe('unclear')
  })

  it('keeps short codes whole', async () => {
    const pumps = sheet(
      rows(700, columns, [
        ['Unit', 'Q1 2023', 'Q2 2023'],
        ['Fan 1', '1.1', '2.2'],
        ['Fan 2', '3.3', '4.4'],
        ['Sample 1a', '5.5', '6.6'],
        ['Sample 1b', '7.7', '8.8'],
      ]),
    )
    for (const [value, near, found] of [
      ['3.3', 'Fan 2 Q2 2023', 'unclear'],
      ['4.4', 'Fan 2 Q2 2023', 'yes'],
      ['7.7', 'Sample 1a', 'unclear'],
      ['7.7', 'Sample 1b', 'yes'],
    ] as const)
      expect([value, near, (await find(pumps, value, { near })).found]).toEqual([
        value,
        near,
        found,
      ])
  })

  it('says when a word is close, but in another table', async () => {
    const two = sheet(
      [700, 580].flatMap((top, i) => [
        [`Table ${i + 1}. Results in ${i ? 'summer' : 'winter'}`, 72, top + 24] as Written,
        ...rows(top, columns, [
          ['City', 'Rain', 'Snow'],
          ['Bergen', `1.${i}`, `2.${i}`],
          ['Tampere', `3.${i}`, `4.${i}`],
        ]),
      ]),
    )
    const answer = await find(two, '2.0', { near: 'summer Bergen snow' })
    expect(notesOf(answer).join(' ')).toContain('not in its row, headings or title: "summer"')
    expect(noteOf(await find(two, '2.0', { near: 'winter Bergen snow' }))).not.toContain(
      'not in its',
    )
    expect((await find(two, '2.0', { near: 'summer snow' })).found).toBe('unclear')
  })

  it('reads years over drawn columns, and pairs of names from both sides', async () => {
    const drawn = (cells: readonly (readonly string[])[]) => {
      const [left, right, bottom] = [
        60,
        60 + 100 * (cells[0]?.length ?? 0),
        716 - 20 * cells.length,
      ]
      return sheet(
        rows(700, [72, 172, 272, 372], cells),
        [
          ...cells.map((_, i) => line(left, 716 - 20 * i, right, 716 - 20 * i)),
          line(left, bottom, right, bottom),
          ...Array.from({ length: (right - left) / 100 + 1 }, (_, i) =>
            line(left + 100 * i, bottom, left + 100 * i, 716),
          ),
        ].join(' '),
      )
    }
    const years = drawn([
      ['Item', '2021', '2022', '2023'],
      ['Travel', '1.1', '47.20', '3.3'],
      ['Rent', '4.1', '5.1', '6.1'],
    ])
    expect((await find(years, '47.20', { near: 'Travel 2023' })).found).toBe('unclear')
    expect((await find(years, '47.20', { near: 'Travel 2022' })).found).toBe('yes')
    const list = (...heads: readonly string[]) =>
      drawn([
        heads,
        ['Screw', '2.2', 'Gear', '5.5'],
        ['Bolt', '3.3', 'Hammer', '6.6'],
        ['Nut', '4.4', 'Wrench', '7.7'],
      ])
    const same = list('Name', 'Price', 'Name', 'Price')
    expect((await find(same, '2.2', { near: 'gear price' })).found).toBe('unclear')
    expect(read(await find(same, '2.2', { near: 'screw price' })).row).toBe('Screw')
    const others = await find(list('Part', 'Price', 'Tool', 'Cost'), '5.5')
    expect(noteOf(others)).toContain('other words stand between the name and the value')
  })

  it('prefers the place with all words, also when its number has a sign', async () => {
    const file = sheet(
      rows(700, columns, [
        ['Item', '2022', '2023'],
        ['Profit', '23.4', '11.1'],
        ['Loss', '-23.4', '12.2'],
      ]),
    )
    const answer = await find(file, '23.4', { near: 'Loss 2022' })
    expect([answer.found, read(answer).row]).toEqual(['unclear', 'Loss'])
  })
})

describe('numbers of more than one word', () => {
  const columns = [72, 200, 300]

  it('does not join the numbers of two cells', async () => {
    const file = sheet(
      rows(700, columns, [
        ['Site', 'Staff', 'Output'],
        ['North', '12', '345'],
        ['South', '14', '400'],
      ]),
    )
    expect((await find(file, '12 345')).found).toBe('no')
    expect((await find(sheet([['Output of 12 345 units', 72, 700]]), '12 345')).found).toBe('yes')
  })

  it('names a sign that stands apart from its number, and no empty cell', async () => {
    const cells = (dash: number) =>
      sheet([
        ...rows(700, columns, [
          ['Item', '2022', '2023'],
          ['Profit', '', '23.4'],
          ['Tax', '1.12', '2.2'],
        ]),
        ['-', dash, 680],
      ])
    const apart = 'A "-" stands before it with a gap'
    expect(notesOf(await find(cells(284), '23.4')).join(' ')).toContain(apart)
    expect(notesOf(await find(cells(206), '23.4')).join(' ')).not.toContain(apart)
  })

  it('names a small raised number behind a value', async () => {
    const words: readonly Written[] = [['The gain is 23.4', 72, 700]]
    const file = sheet(words, 'BT /F 6 Tf 1 0 0 1 144 704 Tm (1) Tj ET')
    expect(notesOf(await find(file, '23.4')).join(' ')).toContain(
      'A small raised "1" stands behind it',
    )
  })
})

describe('the picture', () => {
  const columns = [72, 170, 260, 350, 440, 520]
  const wide = sheet(
    rows(740, columns, [
      ['Station', 'April', 'May', 'June', 'July', 'August'],
      ...Array.from({ length: 24 }, (_, i) => [
        `Station ${i + 1}`,
        ...[1, 2, 3, 4, 5].map((month) => `${10 + i}.${month}7`),
      ]),
    ]),
  )

  it('holds the budget and says what was left out', async () => {
    for (const maxTokens of [16, 30, 60, 120, 400]) {
      const { picture, found, citations } = await find(wide, '31.57', { maxTokens })
      expect(found).toBe('yes')
      expect(citations[0]?.regions.length).toBeGreaterThan(2)
      expect(picture?.tokens).toBeLessThanOrEqual(maxTokens)
      if (maxTokens === 16)
        expect(picture?.shows).toMatch(/[Oo]ther parts of the row|Left out for/u)
      if (maxTokens === 400) expect(picture?.shows).not.toMatch(/of the row are left|Left out/u)
    }
  })

  it('leads from each part back to the page', async () => {
    const { picture, citations } = await find(wide, '31.57')
    if (!picture) throw new Error('No picture')
    expect(picture.position.length).toBeGreaterThan(1)
    for (const { role, x, y, width, height } of citations[0]?.regions ?? []) {
      const [across, down] = [Math.floor(x + width / 2), Math.floor(y + height / 2)]
      const shown = picture.fromFile(across, down)
      if (!shown) throw new Error(`The ${role} is not in the picture`)
      const back = picture.toFile(shown.x, shown.y)
      expect(Math.abs(back.x - across) + Math.abs(back.y - down)).toBeLessThan(3)
    }
  })
})

describe('names in unusual tables', () => {
  const five = [72, 150, 200, 250, 300, 350]
  /** Three rows of numbers: 11.11, 12.11 and so on in the first one. */
  const body = (top: number, columns: readonly number[]) =>
    rows(
      top,
      columns,
      ['Fan', 'Pump', 'Relay'].map((name, i) => [
        name,
        ...columns.slice(1).map((_, j) => `${10 * (i + 1) + j + 1}.11`),
      ]),
    )
  const headings = async (words: readonly Written[], value: string) => {
    const answer = await find(sheet(words), value)
    return { names: read(answer).headings, notes: notesOf(answer).join(' ') }
  }

  it('keeps the words of a wide heading together, and says when it can have more columns', async () => {
    const words = [
      ...rows(712, [350], [['Indoor']]),
      ...rows(700, [150, 250, 350], [['Phase B', 'Before 2', '3']]),
      ...rows(680, five, [['', 'Low', 'Mid', 'Low', 'Mid', 'Low']]),
      ...body(660, five),
    ]
    // "Phase B" is right here. The page has no lines that show it, so the answer has to say so.
    const open = await headings(words, '12.11')
    expect(open.names).toEqual(['Mid'])
    expect(open.notes).toContain('a wide heading above can belong to it too')
    expect((await headings(words, '13.11')).names).toEqual(['Before 2', 'Low'])
    expect((await headings(words, '15.11')).names).toEqual(['Indoor 3', 'Low'])
  })

  it('finds wide headings at the edge of their columns, and says when their end is open', async () => {
    const words = [
      ...rows(700, [150, 300], [['Phase A', 'Phase B']]),
      ...rows(680, five, [['Part', 'Gain', 'Loss', 'Level', 'Cost', 'Total']]),
      ...body(660, five),
    ]
    const inside = await headings(words, '14.11')
    expect(inside.names).toEqual(['Phase B', 'Cost'])
    expect(inside.notes).not.toContain('a wide heading above')
    const open = await headings(words, '15.11')
    expect(open.names).toEqual(['Total'])
    expect(open.notes).toContain('a wide heading above can belong to it too')
  })

  it('reads a year with a mark as a heading', async () => {
    const words = [
      ...rows(700, [150, 250], [['2024 2', '2023 3']]),
      ...rows(680, five.slice(0, 5), [['Part', 'Low', 'Mid', 'Low', 'Mid']]),
      ...body(660, five.slice(0, 5)),
    ]
    expect((await headings(words, '14.11')).names).toEqual(['2023 3', 'Mid'])
    // A mark in a line of its own is not read as a part of the year.
    const wrapped = [
      ...rows(712, [250], [['2023']]),
      ...rows(700, [150, 250], [['2024', '3']]),
      ...rows(680, five.slice(0, 5), [['Part', 'Low', 'Mid', 'Low', 'Mid']]),
      ...body(660, five.slice(0, 5)),
    ]
    const { names, notes } = await headings(wrapped, '13.11')
    expect(names).toEqual(['Low'])
    expect(notes).toContain('more words stand right above the headings')
  })

  it('takes the first line of a heading from below a caption', async () => {
    const columns = [72, 111, 200, 270]
    const words: readonly Written[] = [
      ['Table 1. Cost of all parts', 72, 712],
      ['Output', 111, 698],
      ...rows(686, columns, [['Item', 'power \\(W\\)', 'Total \\(W\\)', 'Loss']]),
      ...body(668, columns),
    ]
    expect((await headings(words, '11.11')).names).toEqual(['Output power (W)'])
  })

  it('does not lose the first line of a heading that stands alone', async () => {
    const columns = five.slice(0, 4)
    const words: readonly Written[] = [
      ['The parts were changed in May.', 72, 724],
      ['Change from', 200, 700],
      ...rows(688, columns, [['Part', 'Gain', 'last year', 'Total']]),
      ...rows(670, columns, [['', 'mm', 'mm', 'mm']]),
      ...body(650, columns),
    ]
    expect((await headings(words, '12.11')).names.join(' ')).toContain('Change from last year')
  })

  it('takes no number into a name when the headings have more lines than the table', async () => {
    const columns = [72, 116, 200, 250]
    const names = [
      ['Part', 'Height', 'Width', 'Gain'],
      ['', 'above', '\\(mm\\)', '\\(dB\\)'],
      ['', 'ground'],
      ['', '\\(mm\\)'],
    ]
    const words = [
      ...names.flatMap((row, i) => rows(700 - 12 * i, columns, [row])),
      ...rows(646, columns, [['Notch 1', '17.17', '61.5', '88.1']]),
      ...rows(632, columns, [['Filter 2', '5.85', '482.4', '89.2']]),
      ...rows(618, columns, [['Relay', '6.85', '48.4', '80.2']]),
    ]
    expect(read(await find(sheet(words), '61.5'))).toEqual({
      row: 'Notch 1',
      headings: ['Width (mm)'],
    })
  })

  it('says when more words stand above a heading', async () => {
    const columns = [72, 150, 240, 330, 420]
    const words = [
      ...rows(700, [150, 330], [['After', 'Later']]),
      ...rows(686, columns, [['Item', 'Revenue', 'Weight', 'Profit', 'Height']]),
      ...body(666, columns),
    ]
    const { names, notes } = await headings(words, '12.11')
    expect(names.at(-1)).toBe('Weight')
    expect(notes).toContain(noLines)
  })

  it('takes the name of a row from the table of the value when two stand side by side', async () => {
    const columns = [72, 130, 190, 250, 330, 390, 450]
    const head = ['Metal', 'Mass', 'Price', 'Town', 'Rain', 'Wind', 'Snow']
    const uneven = rows(700, columns, [
      head,
      ['Copper', '11.5', '12.5', 'Bergen', '13.5', '14.5', '15.5'],
      ['Nickel', '21.5', '22.5'],
      ['Silver', '31.5', '32.5', 'Narvik', '33.5', '34.5', '35.5'],
      ['', '', '', 'Molde', '43.5', '44.5', '45.5'],
      ['Zinc', '51.5', '52.5'],
    ])
    expect(read(await find(sheet(uneven), '34.5'))).toEqual({ row: 'Narvik', headings: ['Wind'] })
    expect(read(await find(sheet(uneven), '32.5'))).toEqual({ row: 'Silver', headings: ['Price'] })
    // Without a gap in the rows, this can be one table too.
    const even = rows(700, columns, [
      head,
      ['Copper', '11.5', '12.5', 'Bergen', '13.5', '14.5', '15.5'],
      ['Nickel', '21.5', '22.5', 'Tromso', '23.5', '24.5', '25.5'],
      ['Silver', '31.5', '32.5', 'Narvik', '33.5', '34.5', '35.5'],
    ])
    const beside = 'other words stand between the name and the value'
    expect(noteOf(await find(sheet(even), '24.5'))).toContain(beside)
    expect(noteOf(await find(sheet(even), '22.5'))).not.toContain(beside)
  })

  it('says when a name can have more words', async () => {
    const columns = [72, 190, 240, 290]
    const words = [
      ...rows(700, columns, [
        ['Part', 'Gain', 'cycle', 'Total'],
        ['Keypad type C with', '11.11', '12.11', '13.11'],
        ['Pump', '21.11', '22.11', '23.11'],
      ]),
    ]
    const { names, notes } = await headings(words, '12.11')
    expect(names).toEqual(['cycle'])
    expect(notes).toContain('Look at the page.')
  })
})

// A text over several columns or rows can have the words of all of them.
describe('a shared text with the names of all columns or rows', () => {
  const columns = [72, 220, 300, 380]
  const table = [
    ['Pump', 'Flow', 'Noise', 'Power'],
    ['Alpha', '11.5', '12.5', '13.5'],
    ['Beta', '21.5', '22.5', '23.5'],
    ['Gamma', '31.5', '32.5', '33.5'],
  ]
  const lines = (count: number, from = 60) =>
    Array.from({ length: count }, (_, i) => line(from, 715 - 20 * i, 440, 715 - 20 * i))
  const down = (top: number, bottom: number) =>
    [60, 210, 290, 370, 440].map((x) => line(x, top, x, bottom))
  const answers = async (
    file: Uint8Array,
    cases: readonly (readonly [string, string, string])[],
  ) => {
    for (const [value, near, found] of cases) {
      const answer = await find(file, value, { near })
      expect([value, near, answer.found]).toEqual([value, near, found])
      if (found === 'unclear') expect(answer.reason).toContain('Other rows or columns')
    }
  }
  const wrongColumn = [
    ['22.5', 'beta noise', 'yes'],
    ['22.5', 'beta power', 'unclear'],
    ['22.5', 'power', 'unclear'],
    ['23.5', 'the power of beta', 'yes'],
  ] as const
  const wrongRow = [
    ['22.5', 'beta noise', 'yes'],
    ['22.5', 'gamma noise', 'unclear'],
    ['32.5', 'noise of gamma', 'yes'],
    ['32.5', 'alpha', 'unclear'],
  ] as const

  it('is not enough in a title', async () => {
    const over = (title: string) => sheet([[title, 72, 726], ...rows(700, columns, table)])
    await answers(over('Table 1. Flow, noise and power of each pump'), wrongColumn)
    await answers(over('Table 1. Results for alpha, beta and gamma'), wrongRow)
  })

  it('is not enough in a wide heading, with and without lines', async () => {
    const words = rows(700, columns, [['', 'Flow, noise and power'], ...table])
    const drawn = [...lines(6), ...down(695, 615), line(60, 715, 60, 695), line(440, 715, 440, 695)]
    await answers(sheet(words), wrongColumn)
    await answers(sheet(words, [...drawn, line(210, 715, 210, 695)].join(' ')), wrongColumn)
  })

  it('is not enough in the name of a group of rows', async () => {
    const [head = [], ...body] = table
    const words = rows(700, columns, [head, ['Alpha, beta and gamma'], ...body])
    await answers(sheet(words), wrongRow)
  })

  it('is not enough in Chinese either', async () => {
    const words = rows(700, columns, [
      ['水泵', '流量值', '噪音值', '功率值'],
      ['甲型', '11.5', '12.5', '13.5'],
      ['乙型', '21.5', '22.5', '23.5'],
    ])
    await answers(asianSheet([['表格流量噪音和功率', 72, 726], ...words]), [
      ['22.5', '乙型 噪音', 'yes'],
      ['22.5', '乙型 功率', 'unclear'],
      ['23.5', '甲型 功率', 'unclear'],
    ])
  })

  it('still confirms when no other name has the word', async () => {
    const words = rows(700, columns, table)
    const file = sheet([['Table 1. Flow, noise and power in the summer test', 72, 726], ...words])
    await answers(file, [
      ['22.5', 'beta noise in the summer', 'yes'],
      ['23.5', 'summer test, beta, power', 'yes'],
    ])
  })

  it('counts a word of the row name for the row only', async () => {
    const names = [
      ['Item', 'Costs', 'Profit'],
      ['Gross profit', '41.5', '42.5'],
      ['Net sales', '51.5', '52.5'],
    ]
    const file = sheet([['Costs and profit by item', 72, 726], ...rows(700, columns, names)])
    await answers(file, [
      ['42.5', 'costs, gross profit', 'unclear'],
      ['41.5', 'costs, gross profit', 'yes'],
    ])
  })
})

it('does not take a sentence when the missing words name another row of a table', async () => {
  const words = rows(
    600,
    [72, 220, 300],
    [
      ['Pump', 'Flow', 'Noise'],
      ['Alpha', '11.5', '12.5'],
      ['Beta', '21.5', '22.5'],
    ],
  )
  const file = sheet([['The loudest pump has a noise of 22.5 dB in this test.', 72, 700], ...words])
  const wrong = await find(file, '22.5', { near: 'alpha pump noise test' })
  expect(wrong.found).toBe('unclear')
  expect(wrong.reason).toContain('Other rows or columns there have "alpha" in their names.')
  expect((await find(file, '22.5', { near: 'beta pump noise' })).found).toBe('yes')
})

it('shows a small part when a picture of the page is too large to be drawn larger', async () => {
  const answer = await find(sheetOnPicture('The mast is 41.5 m high.'), '41.5')
  expect(answer.found).toBe('yes')
  expect(answer.picture?.shows).toContain('too large to draw this part any larger')
  // The picture behind the words is there.
  const { data } = await openImage(answer.picture?.bytes ?? new Uint8Array()).pixels()
  expect(data[0]).toBe(200)
})

describe('notes', () => {
  it('warns about the cited words only', async () => {
    const words: readonly Written[] = [
      ['The mast is 41.5 m high.', 72, 700],
      ['The hidden depth is 12.3 m.', 72, 500],
    ]
    const [first, second] = words
    if (!first || !second) return
    // Mode 3 stores words without drawing them, as text recognition does.
    const file = sheet([first], `BT 3 Tr /F 10 Tf 1 0 0 1 72 500 Tm (${second[0]}) Tj ET 0 Tr`)
    const seen = await find(file, '41.5')
    expect(notesOf(seen)).toEqual([])
    const hidden = await find(file, '12.3')
    expect(notesOf(hidden).join(' ')).toContain('text recognition')
    expect(notesOf(hidden).join(' ')).toContain('Nothing is to be seen')
  })
})
