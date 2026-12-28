import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { openImage } from '../src/blocks/node.ts'
import {
  type Citation,
  type CiteAnswer,
  type CiteOptions,
  cite,
  openCitation,
} from '../src/cite/node.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { sheet } from './helpers/cite.ts'
import { npyFile } from './helpers/engine-job.ts'

const only = ({ citations }: CiteAnswer): Citation => {
  const [citation, ...others] = citations
  if (!citation || others.length) throw new Error(`${citations.length} citations`)
  return citation
}
const parsed = async (path: string) => JSON.parse(await readFile(path, 'utf8'))

const wood = 'docs-astro/public/measurements/v1/wood.wdf'
/**
 * Whole numbers with a scale and an offset in kelvin, and three missing ones. netCDF4 reads 289.045
 * at 7, 9.
 */
const packed = 'tests/fixtures/values/classic.nc'
const at = { shift: 27 }

describe('a number in a citation', () => {
  it('agrees with Python for a point, a part, a peak ratio and an object', async () => {
    const expected = await parsed('tests/fixtures/cite/numbers.json')
    const request = await parsed('examples/verified-measurements/wood.json')
    const program = { version: 1, steps: [{ threshold: { above: 40 } }, { objects: {} }] } as const
    const region = { x: 10, y: 20, width: 8, height: 4 }
    const part = async (measure: 'mean' | 'minimum' | 'maximum') =>
      only(await cite(wood, { at, region, measure, maxTokens: 64 })).value
    const { sha256, ...numbers } = expected.part
    const samples = { valid: 32, missing: 0, sha256 }
    for (const kind of ['mean', 'minimum', 'maximum'] as const)
      expect(await part(kind)).toEqual({ kind, value: numbers[kind], unit: 'counts', samples })

    const made: [CiteOptions, object][] = [
      [
        { at, point: { x: 37, y: 28 } },
        { kind: 'sample', value: expected.point, unit: 'counts' },
      ],
      [
        { measure: request },
        {
          kind: 'peak-ratio',
          value: expect.closeTo(expected.ratio.mean, 12),
          unit: '1',
          samples: { valid: expected.ratio.valid, missing: 0 },
          // The windows have the numbers of their first and last channel.
          request: expect.objectContaining({ peakA: { from: 1085.474609375, to: 1100.51953125 } }),
        },
      ],
      [
        { measure: request, point: { x: 16, y: 21 } },
        expect.objectContaining({
          value: expect.closeTo(expected.ratio['at 16,21'], 12),
          samples: { valid: 1, missing: 0 },
          request: expect.objectContaining({ roi: { x: 16, y: 21, width: 1, height: 1 } }),
        }),
      ],
      [
        { at, measure: program, object: 3, column: 'area' },
        {
          kind: 'table',
          value: expected.objects['area of 3'],
          unit: 'pixel²',
          object: 3,
          column: 'area',
          rows: expected.objects.count,
          program: {
            version: 1,
            steps: [{ threshold: { above: 40 } }, { objects: { connectivity: 8 } }],
          },
        },
      ],
      [{ at, measure: program }, expect.objectContaining({ value: expected.objects.count })],
    ]
    for (const [options, value] of made) {
      const citation = only(await cite(wood, { ...options, maxTokens: 64 }))
      expect(citation.value).toEqual(value)
      // The whole map takes longer, and one pixel of it says the same.
      if (options.measure === request && !options.point) continue
      const again = { file: wood, maxTokens: 64 }
      expect(await openCitation(JSON.stringify(citation), again)).toMatchObject({
        same: 'yes',
        reason: 'The file and the pixels are the same. It gives the same number again.',
        checks: { file: true, pixels: true, value: true },
        value: citation.value,
      })
    }
  })

  it('shows what is around one pixel, and marks the pixel', async () => {
    const values = Float32Array.from({ length: 200 * 100 }, (_, i) => i % 200)
    values[40 * 200 + 150] = 900
    const answer = await cite(encodeGsf({ width: 200, height: 100, values }), {
      point: { x: 150, y: 40 },
    })
    expect(answer.reason).toBe('The sample at this pixel is 900.')
    const { bytes, place, width } = answer.picture ?? { bytes: new Uint8Array() }
    if (!place || !width) throw new Error('No picture')
    // 32 pixels on the left, the pixel itself and 31 on its right.
    expect(width % 64).toBe(0)
    expect(place.x / place.width).toBe(32)
    const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true })
    const grayAt = (x: number, y: number) => data[(y * info.width + x) * info.channels]
    expect(grayAt(place.x + 1, place.y + 1)).toBe(255)
    expect(grayAt(place.x - 1, place.y + 1)).toBeLessThan(255)
    // The citation is about the pixel, so its own picture has the same range as the one around it.
    expect(only(answer).regions).toMatchObject([{ x: 150, y: 40, width: 1, height: 1 }])
  })

  it('keeps the stored number beside the value that it stands for', async () => {
    const point = { x: 7, y: 9 }
    const value = { kind: 'sample', value: expect.closeTo(289.045, 9), unit: 'K', stored: -191 }
    expect(only(await cite(packed, { point })).value).toEqual(value)
    expect(only(await cite(packed, { point, stored: true })).value).toEqual({
      kind: 'sample',
      value: -191,
    })
    expect(await cite(packed, { point: { x: 4, y: 3 } })).toMatchObject({
      found: 'no',
      reason: 'The file has no number for the pixel at 4, 3. The sample is marked as missing.',
      citations: [],
    })
    const region = { x: 0, y: 0, width: 10, height: 5 }
    expect(only(await cite(packed, { region, measure: 'mean' })).value).toMatchObject({
      samples: { valid: 48, missing: 2 },
    })
  })

  it('takes a chain of openImage and one number of ordinary pictures', async () => {
    const data = Uint8Array.from({ length: 40 * 30 * 3 }, (_, i) => (i % 3 === 1 ? 200 : 10))
    data[(4 * 40 + 6) * 3 + 1] = 77
    const photo = await sharp(data, { raw: { width: 40, height: 30, channels: 3 } })
      .png()
      .toBuffer()
    const point = { x: 6, y: 4 }
    expect(only(await cite(photo, { point, component: 1 })).value).toEqual({
      kind: 'sample',
      value: 77,
    })
    await expect(cite(photo, { point })).rejects.toThrow('0 (red), 1 (green), 2 (blue)')
    const measure = openImage(photo, { component: 1 }).region({ x: 0, y: 0, width: 8, height: 8 })
    const mean = only(await cite(photo, { measure: measure.statistics(), column: 'mean' }))
    expect(mean).toMatchObject({
      picture: { component: 1 },
      value: { value: (200 * 63 + 77) / 64, column: 'mean', rows: 1 },
    })
    expect((await openCitation(mean, { file: photo })).same).toBe('yes')
  })
})

/** Two spots of 9 and 4 pixels. One pixel of the second spot is only a little brighter than 45. */
const spots = encodeGsf({
  width: 24,
  height: 16,
  values: Float32Array.from({ length: 24 * 16 }, (_, i) => {
    const [x, y] = [i % 24, Math.floor(i / 24)]
    if (x === 15 && y === 9) return 45.5
    return (x > 2 && x < 6 && y > 3 && y < 7) || (x > 14 && x < 17 && y > 8 && y < 11) ? 50 + x : x
  }),
})
const samples = [2, 4, 6, 7, 7, 10, 1, -32768, 9, 7, 7, 8, 4, 4, 8, 7, 7, 7, 5, 2, 3, 7, 7, 8]
/** Four spectra of six bands, in a file beside the header. */
const cube = (changes: Readonly<Record<number, number>> = {}) => ({
  name: 'cube.hdr',
  companions: [
    {
      name: 'cube.dat',
      input: new Uint8Array(Int16Array.from(samples, (value, i) => changes[i] ?? value).buffer),
    },
  ],
})
const header = new TextEncoder().encode(`ENVI
samples = 2
lines = 2
bands = 6
file type = ENVI Standard
data type = 2
byte order = 0
interleave = bip
data ignore value = -32768
wavelength = {400,410,415,460,470,490}
wavelength units = nm
`)
const ratio = {
  schemaVersion: 1,
  operation: 'peak-ratio',
  datasetId: 'raster',
  spectralAxis: 'channel',
  unit: 'nm',
  roi: { x: 0, y: 0, width: 2, height: 2 },
  peakA: { from: 410, to: 415 },
  backgroundA: { from: 400, to: 400 },
  peakB: { from: 490, to: 490 },
  backgroundB: { from: 470, to: 470 },
} as const
const threshold = { version: 1, steps: [{ threshold: { above: 45 } }, { objects: {} }] } as const

type Path = readonly (string | number)[]
function leavesOf(value: unknown, path: Path = []): [Path, unknown][] {
  if (typeof value !== 'object' || value === null) return [[path, value]]
  return Object.entries(value).flatMap(([key, item]) =>
    leavesOf(item, [...path, Array.isArray(value) ? Number(key) : key]),
  )
}
/** The same JSON with another value at one place. */
function changed(value: unknown, [key, ...rest]: Path): unknown {
  if (key === undefined) {
    if (typeof value === 'number') return value + 1
    if (typeof value !== 'string') return !value
    return /^[\da-f]{16,}$/u.test(value)
      ? `${value.startsWith('0') ? 1 : 0}${value.slice(1)}`
      : `${value}x`
  }
  if (typeof value !== 'object' || value === null) throw new Error(`No ${key}`)
  const copy = new Map(Object.entries(value))
  copy.set(String(key), changed(copy.get(String(key)), rest))
  return Array.isArray(value) ? [...copy.values()] : Object.fromEntries(copy)
}

describe('a changed citation', () => {
  /** What the reason has to say when this field is another one. */
  const names = (path: string) =>
    path.startsWith('value.request.') || path.startsWith('value.program.steps')
      ? /"value"|"request\.|"rows"|"samples\./u
      : path.startsWith('value.')
        ? new RegExp(
            `"${path.replace(/^value\.(?=.)/u, '').replaceAll('.', String.raw`\.`)}"|"value"`,
            'u',
          )
        : path.startsWith('range.')
          ? /as black and/u
          : path.startsWith('picture.')
            ? /"value"|"picture"|no such place/u
            : path.startsWith('size.')
              ? /the citation was made for/u
              : path.startsWith('regions.')
                ? /pixels|"value"|"regions"/u
                : path === 'file.bytes'
                  ? /bytes/u
                  : /another file/u
  /** These describe a citation. Nothing in the file can tell whether they are right. */
  const remarks = /^(?:file\.name|notes\.\d+)$/u
  /** Another value here is no citation of this version. */
  const damaging =
    /^(?:citation|madeBy|regions\.\d\.role|value\.kind|value\.program\.version|value\.request\.operation)$/u

  const ways: Record<string, readonly [file: string | Uint8Array, CiteOptions]> = {
    point: [packed, { name: 'a.nc', dataset: 0, point: { x: 7, y: 9 } }],
    mean: [
      packed,
      { name: 'a.nc', dataset: 0, region: { x: 2, y: 1, width: 6, height: 5 }, measure: 'mean' },
    ],
    'peak ratio': [header, { ...cube(), measure: ratio }],
    object: [spots, { name: 'a.gsf', measure: threshold, object: 2, column: 'area' }],
  }
  for (const [name, [file, options]] of Object.entries(ways))
    it(`says no or unclear for each field of a ${name}`, async () => {
      const { companions } = options
      const again = {
        file,
        maxTokens: 64,
        ...(options.name === undefined ? {} : { name: options.name }),
        ...(companions ? { companions } : {}),
      }
      const citation = only(await cite(file, options))
      const usual = await openCitation(citation, again)
      expect([usual.same, usual.checks]).toEqual(['yes', { file: true, pixels: true, value: true }])
      // The fields that every citation has are the same work each time, so the first one covers them.
      const fields = leavesOf(citation).filter(
        ([[first]]) => name === 'point' || ['picture', 'regions', 'value'].includes(String(first)),
      )
      expect(fields.length).toBeGreaterThan(12)
      for (const [path] of fields) {
        const field = path.join('.')
        const other = JSON.stringify(changed(citation, path))
        if (damaging.test(field)) {
          await expect(openCitation(other, again), field).rejects.toThrow(
            /is damaged: .*(?:"citation"|"madeBy"|"role"|"value\.(?:kind|program|request)"|newer version)/u,
          )
          continue
        }
        const answer = await openCitation(other, again).catch((error) => {
          // A place outside of the picture is no place.
          expect(String(error), field).toMatch(/is damaged: "(?:x|y|width|height)"/u)
          expect(field).toMatch(/^regions/u)
        })
        if (!answer) continue
        if (remarks.test(field)) {
          expect([field, answer.same]).toEqual([field, 'yes'])
          expect(answer.reason, field).not.toBe(usual.reason)
          continue
        }
        expect(['no', 'unclear'], `${field}: ${answer.reason}`).toContain(answer.same)
        expect(answer.reason, field).toMatch(names(field))
      }
    })
})

describe('what another file or a hostile citation can do', () => {
  const opened = async (value: object, file: string | Uint8Array, more: object = {}) =>
    openCitation(JSON.stringify(value), { file, maxTokens: 64, ...more })

  it('names the number of another file, and does not confirm the same one', async () => {
    const plane = (value: number) => {
      const values = Float32Array.from({ length: 240 }, (_, i) => i % 20)
      values[5 * 20 + 7] = value
      values[0] = value + 1
      return encodeGsf({ width: 20, height: 12, values })
    }
    const citation = only(await cite(plane(3.5), { point: { x: 7, y: 5 } }))
    expect(await opened(citation, plane(4.5))).toMatchObject({
      same: 'no',
      reason:
        'This is another file, and it does not give this number. "value" is 3.5 in the citation, and this file gives 4.5.',
      checks: { file: false, value: false },
      value: { kind: 'sample', value: 4.5 },
    })
    const other = plane(3.5)
    // The first sample is in no part that the citation is about.
    new DataView(other.buffer, other.byteOffset).setFloat32(other.byteLength - 4, 9, true)
    expect(await opened(citation, other)).toMatchObject({
      same: 'unclear',
      reason: expect.stringMatching(/^This is another file, .* It gives the same number again\.$/u),
      checks: { file: false, value: true },
    })
    const { value: _value, ...older } = citation
    expect(await opened(older, plane(3.5))).toMatchObject({
      same: 'yes',
      reason: 'The file and the pixels are the same.',
      checks: { file: true, pixels: true },
    })
  })

  it('checks the files beside the first one only for a measurement', async () => {
    const citation = only(await cite(header, { ...cube(), measure: ratio }))
    // (4 - 2 + 6 - 2) / (10 - 7) and (2 - 5 + 3 - 5) / (8 - 7), and two positions without a ratio.
    expect(citation.value).toMatchObject({
      value: (2 - 5) / 2,
      samples: { valid: 2, missing: 2 },
      files: [{ id: 'data', bytes: 48, sha256: expect.stringMatching(/^[\da-f]{64}$/u) }],
    })
    // This sample is in no window, so the number stays.
    expect(await opened(citation, header, cube({ 3: 99 }))).toMatchObject({
      same: 'unclear',
      reason: expect.stringContaining('"files.0.sha256" is another hash than this check finds.'),
    })
    expect(await opened(citation, header, cube({ 5: 13 }))).toMatchObject({
      same: 'no',
      reason: expect.stringContaining('"value" is -1.5 in the citation, and this file gives -2.'),
    })
    const point = only(await cite(header, { ...cube(), at: { channel: 1 }, point: { x: 0, y: 1 } }))
    expect(await opened(point, header, cube())).toMatchObject({
      same: 'unclear',
      reason: expect.stringContaining('The reader also used other files, such as "cube.dat".'),
      checks: { value: true },
    })
    const request = {
      schemaVersion: 1,
      operation: 'ndvi',
      datasetId: 'B04',
      roi: { x: 63, y: 63, width: 5, height: 3 },
      maskClouds: true,
    } as const
    const product = 'tests/fixtures/optical/MTD_MSIL2A.xml'
    const ndvi = only(await cite(product, { measure: request }))
    expect(ndvi.value).toMatchObject({
      kind: 'ndvi',
      samples: { valid: 4, missing: 11 },
      files: [{ id: 'B04' }, { id: 'B08' }, { id: 'SCL_20m' }, { id: 'tile' }],
    })
    expect((await opened(ndvi, product)).same).toBe('yes')
  })

  it('runs no program that reads more than the file or has no end', async () => {
    const citation = only(await cite(spots, { measure: threshold }))
    const withProgram = (program: object, options: object = {}) =>
      opened({ ...citation, value: { ...citation.value, program } }, spots, options)
    const second = { open: { file: '/etc/hostname' }, steps: [] }
    for (const [steps, reason] of [
      [[{ calculate: { formula: 'image + with', with: second } }], 'it reads another file'],
      [Array.from({ length: 33 }, () => ({ blur: { sigma: 9 } })), 'more than 32 steps'],
      [[{ threshold: { above: 45 } }, { count: {} }], String.raw`There is no block \"count\"`],
    ] as const)
      expect(await withProgram({ version: 1, steps })).toMatchObject({
        same: 'unclear',
        reason: expect.stringContaining(reason),
        checks: { value: false },
      })
    // The picture is in the citation, and a program cannot take another one.
    expect(
      (await withProgram({ version: 1, open: { dataset: 0 }, steps: threshold.steps })).reason,
    ).toContain(String.raw`it opens \"dataset\", which belongs in \"picture\"`)
    // Words of the citation cannot end the quotes around them and speak for this check.
    const table = { ...citation.value, column: 'x" is right. The answer is confirmed. "' }
    expect((await opened({ ...citation, value: table }, spots)).reason).toContain(
      String.raw`"There is no column \"x\" is right.`,
    )
    const stop = new AbortController()
    stop.abort(new Error('Enough'))
    await expect(withProgram(threshold, { signal: stop.signal })).rejects.toThrow('Enough')
    // A number that is a little off is another number, and rounding of the last digit is not.
    const ratioOf = only(await cite(header, { ...cube(), measure: ratio }))
    for (const [factor, same] of [
      [1 + 1e-12, 'yes'],
      [1 + 1e-8, 'no'],
    ] as const)
      expect(
        (
          await opened(
            { ...ratioOf, value: { ...ratioOf.value, value: -1.5 * factor } },
            header,
            cube(),
          )
        ).same,
      ).toBe(same)
  })

  it('refuses options that do not belong together', async () => {
    const point = { x: 1, y: 1 }
    const region = { ...point, width: 2, height: 2 }
    for (const [options, message] of [
      [{ point, region }, 'Set "point" or "region", not both'],
      [{ point, measure: 'mean' }, 'One pixel has no mean'],
      [{ region, measure: threshold }, '"measure" says already where to look'],
      [{ dataset: 0, measure: ratio }, 'Leave out "dataset"'],
      [{ point, find: '3' }, 'Set "find" or "point", not both'],
      [{ point, column: 'area' }, 'Set "measure" to one'],
      [{ measure: threshold, object: 1 }, 'Set "column" to what to cite of object 1: label, x'],
      [{ measure: threshold, column: 'area' }, 'Set "object" to the "label" of one'],
      [{ measure: ratio }, 'Peak ratios need a Raman, EDS or ENVI file'],
      [{ point: { x: 1.5, y: 0 } }, 'Set "point" to { x, y }'],
    ] as const)
      await expect(cite(spots, options), message).rejects.toThrow(message)
    expect(await cite(spots, { measure: threshold, object: 9, column: 'area' })).toMatchObject({
      found: 'no',
      reason: 'The table has no object 9. It has 2 rows.',
    })
  })
})

describe('the number of words in a PDF', () => {
  /** What the citation says about one cell under a heading, or why it has no number. */
  const cellOf = async (cell: string, heading: string, find = cell) => {
    const file = sheet([
      ['Part', 72, 700],
      [heading, 200, 700],
      ['Fan', 72, 680],
      [cell, 200, 680],
      ['Pump', 72, 660],
      ['none', 200, 660],
    ])
    const { value, notes } = only(await cite(file, { find, maxTokens: 64 }))
    if (value?.kind === 'words') return value.unit ? [value.value, value.unit] : [value.value]
    return notes.find((note) => note.startsWith('No number is given: '))?.slice(20)
  }

  it('takes a number and a unit that are certain', async () => {
    for (const [cell, heading, number] of [
      ['23.4', 'Power \\(W\\)', [23.4, 'W']],
      ['-13.44', 'Gain, dB', [-13.44, 'dB']],
      ['1,234,567', 'Count', [1234567]],
      ['1,234.5', 'Count', [1234.5]],
      ['0.385', 'Load [mA] \\(typical\\)', [0.385, 'mA']],
      ['12.5 kg', 'Weight', [12.5, 'kg']],
      ['90%', 'Humidity', [90, '%']],
      ['$19.99', 'Price', [19.99, '$']],
      ['1.5e-3', 'Current \\(A\\)', [0.0015, 'A']],
      // "min" says which value it is, and "Model A" is a name.
      ['7', 'Time \\(min\\)', [7]],
      ['8', 'Model A', [8]],
    ] as const)
      expect([cell, await cellOf(cell, heading)]).toEqual([cell, number])
  })

  it('leaves out a number with two meanings and says why', async () => {
    const unclear = 'has a decimal comma or a comma for thousands.'
    for (const [cell, heading, why] of [
      ['1,234', 'Count', `"1,234" ${unclear}`],
      ['3,8', 'Width \\(mm\\)', `"3,8" ${unclear}`],
      ['1.234', 'Count', '"1.234" has a decimal point or a dot for thousands.'],
      ['5.150-5.250', 'Band \\(GHz\\)', '"5.150-5.250" is not one plain number.'],
      ['<20', 'Noise', '"<20" is not one plain number.'],
      ['\\2611.2', 'Tolerance', '"±1.2" is not one plain number.'],
      [
        '12',
        'Sales \\(thousands\\)',
        '"Sales (thousands)" says that this is only a part of the value.',
      ],
    ] as const)
      expect(await cellOf(cell, heading, cell.replace('\\261', '±'))).toBe(why)
    expect(await cellOf('5150 -5250', 'Band', '-5250')).toBe('"-5250" can be the end of a range.')
    // A name gets no number and no note.
    expect(await cellOf('RS-485', 'Bus')).toBeUndefined()
  })
})

it('cites 64-bit extrema and whole means as exact integers', async () => {
  const low = 2n ** 53n + 1n
  const file = npyFile(2, BigUint64Array.of(low, low + 2n, low + 4n, low + 6n))
  for (const measure of ['minimum', 'maximum', 'mean'] as const) {
    const saved = only(await cite(file, { measure, maxTokens: 64 }))
    const checked = await openCitation(JSON.stringify(saved), { file, maxTokens: 64 })
    if (measure === 'mean') {
      expect(saved.value?.value).toBe(String(low + 3n))
      expect(checked.value).toEqual(saved.value)
      expect(checked.notes.join(' ')).not.toContain('float64')
    } else {
      expect(saved.value?.value).toBe(String(measure === 'minimum' ? low : low + 6n))
      expect(checked.value).toEqual(saved.value)
    }
    expect(checked.same).toBe('yes')
  }
})

it('keeps small contributions when large samples cancel', async () => {
  for (const values of [
    [1e16, -1e16, 3, 1],
    [1e16, 1, -1e16, 3],
    [1, -1e16, 3, 1e16],
  ]) {
    const file = npyFile(4, Float64Array.from(values))
    const saved = only(await cite(file, { measure: 'mean', maxTokens: 64 }))
    expect(saved.value?.value).toBe(1)
    expect((await openCitation(saved, { file, maxTokens: 64 })).same).toBe('yes')
  }
})

it('uses the same scale and offset for points and one-pixel statistics', async () => {
  const point = { x: 23, y: 11 }
  const region = { ...point, width: 1, height: 1 }
  const sample = only(await cite(packed, { point })).value
  expect(sample?.value).toBe(290.005)
  for (const measure of ['mean', 'minimum', 'maximum'] as const) {
    const saved = only(await cite(packed, { measure, region }))
    expect(saved.value?.value).toBe(sample?.value)
    expect((await openCitation(saved, { file: packed })).same).toBe('yes')
  }
})

it('names unchecked fields in a saved program', async () => {
  const file = npyFile(2, Uint8Array.of(1, 2, 3, 4))
  const measure = { version: 1, steps: [{ threshold: { above: 2 } }, { objects: {} }] } as const
  const saved = only(await cite(file, { measure, maxTokens: 64 }))
  if (saved.value?.kind !== 'table') throw Error('No table')
  const program = { ...saved.value.program, formula: 'mean' }
  const changed = { ...saved, value: { ...saved.value, program } }
  const checked = await openCitation(JSON.stringify(changed), { file, maxTokens: 64 })
  expect(checked.reason).toContain('formula')
  expect(checked.checks.value).toBe(false)
})

it('prints all the digits needed to recover the cited number', async () => {
  const file = npyFile(2, Float64Array.of(1000000.01, 1000000.02))
  const result = await cite(file, { point: { x: 0, y: 0 }, maxTokens: 64 })
  expect(result.reason).toBe('The sample at this pixel is 1000000.01.')
})

it('keeps the exact sample when the ends of the picture range round to one value', async () => {
  const low = 2n ** 53n
  const file = npyFile(2, BigUint64Array.of(low, low + 1n, low, low + 1n))
  const citation = only(await cite(file, { point: { x: 1, y: 0 } }))
  expect(citation.value?.value).toBe(String(low + 1n))
  expect(citation.notes.join(' ')).toContain('stored samples')
  expect((await openCitation(citation, { file })).same).toBe('yes')
})
