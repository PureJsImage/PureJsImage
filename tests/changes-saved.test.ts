import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { findChanges } from '../src/changes/node.ts'
import type { DocumentChanges, FolderChanges } from '../src/changes/types.ts'
import { paper, scene, signed } from './helpers/changes.ts'
import { objects, streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'

async function documents(old: Buffer, next: Buffer): Promise<DocumentChanges> {
  const changes = await findChanges(old, next)
  if (changes.kind !== 'documents') throw new Error('Expected documents')
  return changes
}
const other = ({ figures }: DocumentChanges) => figures.filter(({ verdict }) => verdict !== 'same')
const verdicts = ({ figures }: DocumentChanges) => figures.map(({ verdict }) => verdict)
const tall = 200
const show = (x: number, y: number, text: string, size = 11) =>
  `BT /F ${size} Tf ${x} ${tall - y} Td (${text}) Tj ET`
/** A small plot: a frame, a grid and a line. */
const plot = (points: string, more = '') => {
  const grid = Array.from({ length: 9 }, (_, i) => `${100 + 40 * i} 30 m ${100 + 40 * i} 150 l S`)
  return `100 30 360 120 re S ${grid.join(' ')} 2 w ${points} S 1 w ${more}`
}
const line = '100 40 m 220 90 l 340 70 l 460 140 l'

describe('a report that another program saved', () => {
  it('finds no change in words and lines that are stored in another way', async () => {
    const old = paper(
      [{ lines: [[72, 170, 'The co-operative ran 3 pumps at 49.2 dB.']], shapes: plot(line) }],
      tall,
    )
    // The same words one by one, a soft hyphen, a word in two layers, and the frame as four bars.
    const next = paper(
      [
        {
          lines: [],
          shapes: [
            plot(line).replace(
              '100 30 360 120 re S',
              '99.5 29.5 361 1 re 99.5 149.5 361 1 re 99.5 30 1 120 re 459.5 30 1 120 re f',
            ),
            show(72, 170, 'The co\xADoperative ran 3 pumps at 49.2 dB.'),
          ].join('\n'),
        },
      ],
      tall,
    )
    const changes = await documents(old, next)
    expect([changes.words, other(changes), changes.failed]).toEqual([[], [], []])
  })

  it('still tells a small digit, a point of a plot and a mark behind the words', async () => {
    const words = (digit: string) => [show(300, 180, `n = 1${digit}4`, 5), show(72, 180, 'Fig. 1')]
    const page = (digit: string, points: string, more = '') =>
      paper([{ lines: [], shapes: [more, plot(points), ...words(digit)].join('\n') }], tall)
    const old = page('2', line)
    const digit = await documents(old, page('3', line))
    expect(digit.words).toMatchObject([
      { kind: 'value', old: { text: '124' }, new: { text: '134' } },
    ])
    const moved = await documents(old, page('2', line.replace('340 70', '340 84')))
    expect(moved.words).toEqual([])
    expect(other(moved)).toMatchObject([{ verdict: 'edited', name: 'drawing on page 1' }])
    const marked = await documents(old, page('2', line, '0.8 0.9 1 rg 66 14 50 14 re f 0 g'))
    expect(other(marked)).toMatchObject([{ verdict: 'unclear', new: { page: 1 } }])
  })

  it('tells a mark behind words that the files show with other letters', async () => {
    const page = (font: string, shapes = '') =>
      paper([{ lines: [[72, 60, 'Open the valve before the pump']], shapes }], 120, font)
    const [old, next] = [page('Unknown-One'), page('Unknown-Two')]
    expect(other(await documents(old, next))).toEqual([])
    // A box larger than the line, one as high as it, and one that begins in the room above it.
    for (const box of ['90 50 60 24', '90 56 60 14', '90 64 60 14']) {
      const marked = page('Unknown-Two', `0.1 0.2 0.6 rg ${box} re f 0 g`)
      expect(other(await documents(old, marked))).toMatchObject([{ verdict: 'unclear' }])
    }
  })

  it('says nothing about a line that moved by a hair, unless something behind it is new', async () => {
    const page = (right: number, up: number, more = '') => {
      const text = `BT /F 11 Tf ${72 + right} ${600 + up} Td (The pump ran for a day) Tj ET`
      return paper([{ lines: [], shapes: `${more}\n100 200 60 60 re f\n${text}` }])
    }
    const old = page(0, 0)
    for (const [right, up] of [
      [0.8, 0],
      [0, 1.2],
      [1, 1],
    ] as const) {
      expect(other(await documents(old, page(right, up)))).toEqual([])
      // An underline and a yellow background.
      for (const more of ['72 597 120 0.4 re f', '1 1 0.4 rg 66 594 170 20 re f 0 g'])
        expect(other(await documents(old, page(right, up, more)))).toMatchObject([
          { name: 'drawing on page 1', verdict: 'unclear' },
        ])
    }
    const both = await documents(old, page(1, 1, '72 597 120 0.4 re 300 300 50 50 re f'))
    expect(other(both)).toMatchObject([{ verdict: 'edited' }])
    expect(other(both)[0]?.reason).toContain('look different here too')
  })

  it('says nothing about a drawing that moved by a hair, unless it has one line more', async () => {
    const page = (move: number, more = '') => {
      const boxes = '120 60 70 50 re S 130 70 20 15 re S 160 70 20 25 re S 120 90 m 100 60 l S'
      const shapes = `0.5 w q 1 0 0 1 ${move} ${move} cm ${boxes} Q ${more}`
      return paper([{ lines: [[72, 20, 'The cab from the left']], shapes }], tall)
    }
    expect(other(await documents(page(0), page(0.5)))).toEqual([])
    // A tick beside the drawing and one inside of it.
    for (const tick of ['200 60 m 200 66 l S', '155 62 m 158 62 l S'])
      expect(other(await documents(page(0), page(0.5, tick)))).toMatchObject([
        { verdict: 'edited', name: 'drawing on page 1' },
      ])
  })

  it('lays a page that was drawn a little smaller on the old one before it compares them', async () => {
    // Boxes and lines on the whole page. Those far from the lower left corner moved the most.
    const marks = Array.from({ length: 60 }, (_, i) => {
      const [x, y] = [40 + (i % 6) * 95, 40 + Math.floor(i / 6) * 72]
      return `${x} ${y} ${20 + (i % 4) * 9} 14 re S ${x + 60} ${y + 7} m ${x + 78} ${y + 20} l S`
    }).join(' ')
    const page = (size: number, more = '') => {
      const text = 'BT /F 11 Tf 72 392 Td (The pump ran for a day) Tj ET'
      const shapes = `q ${size} 0 0 ${size} 0 0 cm 0.6 w ${marks} ${more} ${text} Q`
      return paper([{ lines: [], shapes }])
    }
    expect(other(await documents(page(1), page(0.999)))).toEqual([])
    const more = other(await documents(page(1), page(0.999, '520 725 m 545 737 l S')))
    expect(more).toMatchObject([{ verdict: 'edited', name: 'drawing on page 1' }])
    expect(more[0]?.changes).toHaveLength(1)
  })

  it('compares the other pages when the commands of one make no sense', async () => {
    const page = (text: string, shapes = '') => ({ lines: [[72, 60, text] as const], shapes })
    const old = paper([page('Page one', 'Q Q 72 20 200 2 re f'), page('Page two at 40 W')], 120)
    const next = paper([page('Page one', 'Q Q 72 20 260 2 re f'), page('Page two at 45 W')], 120)
    const changes = await documents(old, next)
    expect(changes.words).toMatchObject([{ kind: 'value', new: { page: 2, text: '45' } }])
    expect(changes.failed).toEqual([])
    expect(changes.notes.join()).toContain('make no sense')
  })

  it('does not draw a page that both files store with the same commands', async () => {
    const picture = await scene(40).jpeg().toBuffer()
    // Such a picture cannot be drawn. Its page counts as failed when it has to be.
    const cut = picture.subarray(0, 400)
    const page = (text: string) => ({
      lines: [[72, 60, 'A page with a damaged picture'] as const, [72, 90, text] as const],
      pictures: [[300, 180, cut] as const],
    })
    const front = (text: string) => ({ lines: [[72, 60, text] as const], shapes: '9 9 9 9 re f' })
    const old = paper([page('First'), front('Old front')], 240)
    const next = [front('Something else'), page('First'), front('Old front')]
    const same = await documents(old, paper(next, 240))
    expect(same.failed).toEqual([])
    const changed = await documents(old, paper([page('Second'), front('Old front')], 240))
    expect(changed.failed.map(({ file }) => file)).toEqual(['new, page 1', 'old, page 1'])
  })

  it('compares pictures whatever their names are, and finds the edit in one of them', async () => {
    const page = async (word: string) => {
      const picture = await (await signed(50, word)).jpeg({ quality: 90 }).toBuffer()
      const file = paper([{ lines: [], pictures: [[72, 180, picture]] }], tall)
      return Buffer.from(file.toString('latin1').replaceAll('/P0', '/P '), 'latin1')
    }
    const [old, next] = [await page('12 A'), await page('17 A')]
    expect(other(await documents(old, next))).toMatchObject([
      { verdict: 'edited', old: { page: 1 }, new: { page: 1 } },
    ])
  })

  it('sees that numbers were set letter by letter below a heading that is new', async () => {
    const page = (joined: boolean, first = 1234567) => {
      const rows = Array.from({ length: 12 }, (_, i) => {
        const [x, y] = [72 + 240 * (i % 2), 150 - 14 * Math.floor(i / 2)]
        const text = String(first + 811_111 * i)
        if (joined) return `BT /F 11 Tf 14 Tc ${x} ${y} Td (${text}) Tj 0 Tc ET`
        return [...text].map((digit, j) => show(x + 20.116 * j, tall - y, digit)).join(' ')
      })
      const heading = `BT /F 11 Tf ${joined ? 8 : 0} Tc 72 180 Td (A day of the year in two rows) Tj 0 Tc ET`
      return paper([{ lines: [], shapes: [heading, ...rows].join('\n') }], tall)
    }
    expect((await documents(page(true), page(false))).words).toEqual([])
    expect((await documents(page(true), page(false, 1234568))).words.length).toBeGreaterThan(0)
  })

  it('finds small marks far apart on a scan, and none in a copy that lies a little aside', async () => {
    const marks = [180, 900].flatMap((x) => [200, 700, 1200, 1450].map((y) => [x, y] as const))
    const scan = async (quality: number, shown: typeof marks, shift = 0) => {
      const rows = Array.from({ length: 34 }, (_, i) =>
        Array.from({ length: 9 }, (_, k) => {
          const [x, wide] = [110 + 115 * k, 40 + ((i * 7 + k * 13) % 5) * 12]
          return `<rect x="${x}" y="${100 + 40 * i}" width="${wide}" height="11" fill="#333"/>`
        }).join(''),
      )
      const more = shown.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="5" fill="#999"/>`)
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1224" height="1584"><rect width="100%"
        height="100%" fill="#f4f2ee"/>${rows.join('')}${more.join('')}</svg>`
      const data = await sharp(Buffer.from(svg)).removeAlpha().jpeg({ quality }).toBuffer()
      const image = '/Subtype/Image/Width 1224/Height 1584/BitsPerComponent 8/ColorSpace/DeviceRGB'
      const picture = streamObject(`${image}/Filter/DCTDecode`, data.toString('latin1'))
      const words = Array.from(
        { length: 34 },
        (_, i) => `1 0 0 1 55 ${736 - 20 * i} Tm (Line ${i}) Tj`,
      )
      const hidden = `BT 3 Tr /F 6 Tf ${words.join(' ')} ET`
      const place = `q 612 0 0 792 ${shift} ${shift} cm /X Do Q ${hidden}`
      const font = '/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>'
      return pageFile(place, `${font}/XObject<</X 5 0 R>>`, [picture], '', '', '612 792')
    }
    const old = await scan(92, [])
    expect(other(await documents(old, await scan(70, [], 0.12)))).toEqual([])
    const [found] = other(await documents(old, await scan(70, marks, 0.12)))
    expect(found?.verdict).toBe('edited')
    const by = 952 / 1224
    const missed = marks.filter(
      ([x, y]) =>
        !found?.changes?.some(({ new: [left, top, wide, high] }) => {
          const [u, v] = [x * by, y * by]
          return u > left && u < left + wide && v > top && v < top + high
        }),
    )
    expect(missed).toEqual([])
  })

  it('does not call the rings of a strong JPEG an edit of a plot', async () => {
    const [w, h] = [400, 180]
    const save = async (strong: boolean, more = '') => {
      let seed = 3
      const random = () => {
        seed = (seed * 16807) % 2147483647
        return seed / 2147483647
      }
      const lines = ['#00f', '#f00'].map((color, k) => {
        const points = Array.from(
          { length: 20 },
          (_, i) => `${20 + (i * 360) / 19},${(40 + k * 64 + 60 * (random() - 0.5)).toFixed(1)}`,
        )
        return `<polyline stroke="${color}" points="${points.join(' ')}"/>
          <rect x="20.5" y="${k * 64 + 6.5}" width="360" height="68" stroke="#000"/>`
      })
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
        <g fill="none">${lines.join('')}</g>${more}</svg>`
      const made = sharp(Buffer.from(svg)).flatten({ background: '#fff' })
      const [data, how] = strong
        ? [await made.jpeg({ quality: 55 }).toBuffer(), '/Filter/DCTDecode']
        : [await made.raw().toBuffer(), '']
      const picture = `/Subtype/Image/Width ${w}/Height ${h}/BitsPerComponent 8/ColorSpace/DeviceRGB${how}`
      const font = '<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>'
      return objects([
        '<</Type/Catalog/Pages 2 0 R>>',
        '<</Type/Pages/Count 1/Kids[3 0 R]>>',
        `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</XObject<</P 5 0 R>>/Font${font}>>>>`,
        streamObject(
          '',
          `q 360 0 0 162 60 50 cm /P Do Q BT /F 11 Tf 72 20 Td (Figure 5. Depth of the core) Tj ET`,
        ),
        streamObject(picture, data.toString('latin1')),
      ])
    }
    const old = await save(false)
    const same = await documents(old, await save(true))
    expect(same.figures.map(({ verdict }) => verdict)).not.toContain('edited')
    const dot = '<circle cx="200" cy="150" r="5"/>'
    const edited = await documents(old, await save(true, dot))
    expect(other(edited)).toMatchObject([{ verdict: 'edited' }])
  })

  it('does not call shapes new that another program stored as a coarse picture', async () => {
    // Dots and bars from the left upper corner of a place 180 wide and 135 high.
    const at = [7, 40, 71, 97, 128, 160].flatMap((x, i) =>
      [9, 33, 58, 84, 110].map(
        (y, j) => [x, y + 3 * ((i + j) % 4), 4 + ((3 * i + j) % 5)] as const,
      ),
    )
    const wide = (size: number) => 2 * size + 6
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="135"><rect width="180" height="135"
      fill="#fff"/>${at.map(([x, y, size]) => `<rect x="${x}" y="${y}" width="${wide(size) / 2}" height="${size}"/>`).join('')}</svg>`
    const coarse = await sharp(Buffer.from(svg)).resize(120, 90).png().toBuffer()
    const data = await sharp(coarse).resize(288, 216, { fit: 'fill' }).jpeg().toBuffer()
    const lines = [[72, 20, 'A key to the map']] as const
    const shapes = at
      .map(([x, y, size]) => `${300 + x} ${737 - y - size} ${wide(size) / 2} ${size} re`)
      .join(' ')
    const drawn = paper([{ lines, shapes: `${shapes} f` }])
    const stored = paper([{ lines, pictures: [[300, 190, data]] }])
    for (const report of [await documents(drawn, stored), await documents(stored, drawn)]) {
      expect(report.figures.length).toBeGreaterThan(0)
      for (const { verdict } of report.figures) expect(['same', 'unclear']).toContain(verdict)
    }
    // Another picture on the place of the shapes is new.
    const photo = await scene(42).jpeg().toBuffer()
    const other = paper([{ lines, pictures: [[300, 190, photo]] }])
    expect(verdicts(await documents(drawn, other))).toContain('new')
    expect(verdicts(await documents(other, drawn))).toContain('gone')
  })

  it('tells a mark beside a picture that touches its edge', async () => {
    const picture = await scene(41).jpeg().toBuffer()
    const page = (mark = '') =>
      paper([{ lines: [[72, 20, 'The dam']], pictures: [[300, 190, picture]], shapes: mark }], tall)
    // The picture starts at 300. It covers two or three points of the marks.
    for (const mark of ['0 0 0.6 rg 275 80 27 30 re f', '320 142 40 7 re f']) {
      const changes = await documents(page(), page(mark))
      expect(changes.figures.find(({ name }) => name.startsWith('drawing'))).toMatchObject({
        verdict: 'edited',
      })
    }
  })

  it('says which page has words that nobody can read', async () => {
    const lines = [[72, 60, 'Pump at 40 W, 230 V, sold in Oslo'] as const]
    // No program knows these names of letters.
    const letters = '<</Differences[80/x1 109/x2 112/x3 117/x4]>>'
    const old = paper([{ lines }], tall)
    const next = paper([{ lines, shapes: '9 9 9 9 re f' }], tall, 'Times-Roman', letters)
    const changes = await documents(old, next)
    expect(changes.words).toEqual([])
    expect(changes.notes.join()).toContain('Page 1 of the new file: some letters cannot be read')
  })

  it('tells a line that is gone behind words that nobody can read', async () => {
    const mean = 'Mean value of the last two groups'
    const page = (white: string, more: string) => {
      const lines = ['Growth of all plants with age', '125', more]
      return paper(
        [
          {
            lines: lines.map((text, i) => [72, 40 + 20 * i, text] as const),
            shapes: `1 g ${show(90.4, 60, white)} 0 g`,
          },
        ],
        tall,
        'Helvetica',
        // No program knows these names of digits.
        '<</Differences[49/x1/x2/x3/x4/x5]>>',
      )
    }
    // The new file has one more digit, but in white.
    const changes = await documents(page('', mean), page('1', ''))
    expect(changes.words).toMatchObject([{ kind: 'gone', old: { text: mean } }])
  })

  it('knows a page that is stored on its side', async () => {
    const lines = [[72, 60, 'The pump runs at 40 W'] as const]
    const plain = paper([{ lines, shapes: '300 20 120 90 re f' }], tall).toString('latin1')
    const box = `[0 0 612 ${tall}]`
    expect(plain).toContain(box)
    // The same page, turned by 90 degrees with all it shows.
    const turned = paper(
      [
        {
          lines: [],
          shapes: `0 1 -1 0 ${tall} 0 cm 300 20 120 90 re f ${show(72, 60, lines[0]?.[2] ?? '')}`,
        },
      ],
      tall,
    ).toString('latin1')
    const next = Buffer.from(turned.replace(box, `[0 0 ${tall} 612]`), 'latin1')
    const changes = await documents(Buffer.from(plain, 'latin1'), next)
    expect([changes.words, other(changes)]).toEqual([[], []])
  })

  it('finds only the changed value of a table that is stored on its side', async () => {
    // The headings share words and stand on different heights, so some of them find no partner.
    const table = (value: string) =>
      [
        ['Feet', 'of pipe', value],
        ['Rate', 'of flow', '21'],
        ['Feet', 'of head', '22'],
      ].flatMap(([first = '', second = '', number = ''], i) => {
        const [x, y] = [60 + 80 * i, 40 + 6 * (i % 2)]
        return [show(x, y, first), show(x, y + 12, second), show(x, 110, number)]
      })
    const page = (shapes: string) => paper([{ lines: [], shapes }], tall)
    const turned = page(`0 1 -1 0 ${tall} 0 cm ${table('41').join(' ')}`).toString('latin1')
    const next = Buffer.from(turned.replace(`[0 0 612 ${tall}]`, `[0 0 ${tall} 612]`), 'latin1')
    const { words } = await documents(page(table('65').join(' ')), next)
    expect(words.map((word) => [word.kind, word.old?.text, word.new?.text])).toEqual([
      ['value', '65', '41'],
    ])
  })

  it('tells words that are gone from the same place of all pages once', async () => {
    const page = (text: string, more: readonly (readonly [number, number, string])[] = []) => ({
      lines: [[72, 60, text] as const, ...more],
    })
    const texts = ['First page', 'Second page', 'Third page']
    const draft = [[250, 110, 'Draft for review']] as const
    const changes = await documents(
      paper(
        texts.map((text) => page(text, draft)),
        tall,
      ),
      paper(
        texts.map((text) => page(text)),
        tall,
      ),
    )
    expect(changes.words).toMatchObject([
      { kind: 'running', old: { text: 'Draft for review' }, times: 3 },
    ])
  })
})

describe('both directions', () => {
  it('gives the mirrored answer', async () => {
    const rows = (...texts: string[]) => texts.map((text, i) => [72, 30 + 16 * i, text] as const)
    const old = paper(
      [
        {
          lines: rows('Valve A 12 EUR', 'Valve A 12 EUR', 'Pump 40 W', 'Belt'),
          shapes: plot(line),
        },
      ],
      tall,
    )
    const next = paper(
      [{ lines: rows('Valve A 12 EUR', 'Pump 45 W', 'Belt', 'Filter'), shapes: plot(line) }],
      tall,
    )
    const [there, back] = [await documents(old, next), await documents(next, old)]
    const kinds = { new: 'gone', gone: 'new' } as const
    const turned = back.words.map(({ kind, old, new: now, ...rest }) => ({
      ...rest,
      kind: kind === 'new' || kind === 'gone' ? kinds[kind] : kind,
      ...(now ? { old: now } : {}),
      ...(old ? { new: old } : {}),
    }))
    expect(there.words.length).toBeGreaterThan(1)
    expect(turned).toEqual(there.words)
  })
})

describe('a new picture that can be a copy', () => {
  it('names the old picture and says that it is not certain', async () => {
    const plain = await scene(20).png().toBuffer()
    const mark = { width: 8, height: 8, channels: 4 as const, background: '#0000001a' }
    const marked = await scene(20)
      .composite([{ input: { create: mark }, left: 121, top: 80 }])
      .png()
      .toBuffer()
    const changes = await findChanges(
      [new File([plain], 'IMG_1.png')],
      [new File([plain], 'IMG_1.png'), new File([marked], 'harbor.png')],
    )
    const { pictures } = changes as FolderChanges
    expect(pictures.find((picture) => picture.new === 'harbor.png')).toEqual({
      verdict: 'new',
      new: 'harbor.png',
      like: 'IMG_1.png',
    })
  })
})
