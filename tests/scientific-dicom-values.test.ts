import { describe, expect, it } from 'vitest'
import { openImage, runMany } from '../src/blocks/index.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { convert } from '../src/convert/index.ts'
import { createImageLibrary } from '../src/index.ts'
import { extract, inspect, preview, readPoint } from '../src/inspect/index.ts'
import type { ScientificAxisIndex, ScientificDataset } from '../src/scientific/dataset.ts'
import { resolveScientificPlaneComponents } from '../src/scientific/dataset.ts'
import { dicomTag, explicitVrLittleEndianUid } from '../src/scientific/formats/dicom/constants.ts'
import { rasterBlockToNumericTile } from '../src/scientific/numeric-tile.ts'
import { createDicomSeriesReader, dicomReader } from '../src/scientific/readers/dicom.ts'
import { scalarNoData, usableScalar } from '../src/scientific/scalar-no-data.ts'
import { projectScientificVolume, sliceScientificVolume } from '../src/scientific/volume.ts'
import { MemorySource } from '../src/source.ts'
import {
  type DicomWriteElement,
  dicomDecimalBytes,
  dicomInt16Bytes,
  dicomMonochromePixelElements,
  dicomTextBytes,
  dicomUInt16Bytes,
  writeDicomPart10,
} from './dicom/part10-writer.ts'
import { readNpy } from './support/programs/read-values.ts'

const classes = {
  CT: '1.2.840.10008.5.1.4.1.1.2',
  MR: '1.2.840.10008.5.1.4.1.1.4',
  PT: '1.2.840.10008.5.1.4.1.1.128',
  enhancedCT: '1.2.840.10008.5.1.4.1.1.2.1',
}
const text = (tag: number, vr: 'CS' | 'LO' | 'UI', value: string): DicomWriteElement => ({
  tag,
  vr,
  value: dicomTextBytes(value),
})
const decimal = (tag: number, ...values: number[]): DicomWriteElement => ({
  tag,
  vr: 'DS',
  value: dicomDecimalBytes(...values),
})
const sequence = (tag: number, ...items: DicomWriteElement[][]): DicomWriteElement => ({
  tag,
  vr: 'SQ',
  items,
})
const rescale = (slope: number, intercept: number, type?: string) => [
  decimal(dicomTag.rescaleIntercept, intercept),
  decimal(dicomTag.rescaleSlope, slope),
  ...(type ? [text(dicomTag.rescaleType, 'LO', type)] : []),
]
const transformed = (slope: number, intercept: number, type?: string) =>
  sequence(dicomTag.pixelValueTransformationSequence, rescale(slope, intercept, type))

interface Made {
  readonly kind?: keyof typeof classes
  readonly samples?: readonly number[]
  readonly frames?: number
  readonly bitsStored?: number
  readonly signed?: boolean
  readonly photometric?: 'MONOCHROME1' | 'MONOCHROME2'
  readonly instance?: number
}
/** One row of 16-bit samples for each frame. */
const file = (
  extras: readonly DicomWriteElement[] = [],
  {
    kind = 'CT',
    samples = [100, 101, 276],
    frames = 1,
    bitsStored = 16,
    signed = true,
    photometric,
    instance = 1,
  }: Made = {},
) => {
  const sopInstance = `1.2.826.0.1.3680043.10.850.1.${instance}`
  const dataset = [
    text(dicomTag.sopClassUid, 'UI', classes[kind]),
    text(dicomTag.sopInstanceUid, 'UI', sopInstance),
    text(dicomTag.modality, 'CS', kind === 'enhancedCT' ? 'CT' : kind),
    ...dicomMonochromePixelElements({
      rows: 1,
      columns: samples.length / frames,
      bitsAllocated: 16,
      bitsStored,
      signed,
      ...(photometric ? { photometric } : {}),
    }),
    ...(frames > 1
      ? [{ tag: dicomTag.numberOfFrames, vr: 'IS' as const, value: dicomTextBytes(`${frames}`) }]
      : []),
    ...extras,
    { tag: dicomTag.pixelData, vr: 'OW' as const, value: dicomInt16Bytes(...samples) },
  ]
  const own = new Set(extras.map(({ tag }) => tag))
  return writeDicomPart10({
    transferSyntax: 'explicit-vr-le',
    fileMeta: [
      { tag: dicomTag.fileMetaInformationVersion, vr: 'OB', value: Uint8Array.of(0, 1) },
      text(dicomTag.mediaStorageSopClassUid, 'UI', classes[kind]),
      text(dicomTag.mediaStorageSopInstanceUid, 'UI', sopInstance),
      text(dicomTag.transferSyntaxUid, 'UI', explicitVrLittleEndianUid),
      text(dicomTag.implementationClassUid, 'UI', '1.2.826.0.1.3680043.10.850.1'),
    ],
    dataset: dataset
      .filter((item) => extras.includes(item) || !own.has(item.tag))
      .sort((a, b) => a.tag - b.tag),
  })
}
const open = async (bytes: Uint8Array) => {
  const document = await dicomReader.open({
    primary: { id: 'primary', source: new MemorySource(bytes) },
  })
  const { metadata, datasets } = document
  const dataset = await document.openDataset(datasets[0]?.id ?? '')
  return { metadata, dataset, descriptor: dataset.descriptor }
}
const component = async (bytes: Uint8Array) => (await open(bytes)).descriptor.components[0]
const input = (bytes: Uint8Array) => new Blob([Uint8Array.from(bytes)])
const samples = async (dataset: ScientificDataset, fixedIndices: ScientificAxisIndex[] = []) => {
  const values: number[] = []
  for await (const block of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices })) {
    const tile = rasterBlockToNumericTile(block)
    for (const value of tile.data) values.push(Number(value))
    tile.release()
  }
  return values
}

describe('What the samples of a DICOM file mean', () => {
  it('states the rescale rule and its unit, and keeps the samples', async () => {
    const bytes = file(rescale(0.5, -20, 'HU'))
    const { dataset, descriptor } = await open(bytes)
    const conversion = { scale: 0.5, offset: -20, unit: 'HU' }
    expect(descriptor.components).toMatchObject([{ kind: 'intensity', conversion }])
    expect(descriptor.components[0]?.unit).toBeUndefined()
    expect(await samples(dataset)).toEqual([100, 101, 276])

    const { datasets } = await inspect(input(bytes))
    expect(datasets[0]?.components).toEqual([{ kind: 'intensity', conversion }])
    const point = await readPoint(input(bytes), { x: 2, y: 0 })
    expect(point).toMatchObject({ value: 276, conversion })
    expect(await extract(input(bytes))).toMatchObject({ conversion })
  })

  it.each([
    { slope: 1, intercept: -1024, samples: [24, 1024, 1084, 2024] },
    { slope: -2, intercept: 1048, samples: [1024, 524, 494, 24] },
  ])('draws one CT window in every call for slope $slope', async (rule) => {
    const { slope, intercept, samples } = rule
    const image = input(file(rescale(slope, intercept, 'HU'), { samples }))
    const range = [-160, 240] as const
    const gray = async (bytes: Uint8Array) => {
      const drawn = await createImageLibrary([pngCodec]).open(bytes)
      return [...(await drawn.grayscale().toRaw()).data]
    }
    for (const palette of ['grayscale', 'viridis'] as const) {
      const drawn = await preview(image, { range, palette })
      expect(drawn.display).toMatchObject({ min: -160, max: 240, unit: 'HU' })
      const pixels = await gray(drawn.bytes)
      // Air is black, water is at 40% and bone is white.
      if (palette === 'grayscale') expect(pixels).toEqual([0, 102, 140, 255])
      const same = await convert(image, { format: 'png', range, palette })
      expect(pixels).toEqual(await gray(same.bytes))
    }
    const { display } = await preview(image)
    expect(display).toMatchObject({ method: 'percentile', min: -1000, max: 1000, unit: 'HU' })
  })

  it('gives samples a unit only when the rule does not change them', async () => {
    expect(await component(file(rescale(1, 0, 'HU')))).toMatchObject({ unit: 'HU' })
    expect(await component(file(rescale(1, 0, 'HU')))).not.toHaveProperty('conversion')
    const none = await component(file())
    expect(none).not.toHaveProperty('unit')
    expect(none).not.toHaveProperty('conversion')
  })

  it('takes HU for a CT without a type, but not for its localizer or another class', async () => {
    const rule = rescale(1, -1024)
    const conversion = { scale: 1, offset: -1024 }
    const imageType = (value: string) => text(dicomTag.imageType, 'CS', value)
    expect((await component(file(rule)))?.conversion).toEqual({ ...conversion, unit: 'HU' })
    const axial = file([...rule, imageType('ORIGINAL\\PRIMARY\\AXIAL')])
    expect((await component(axial))?.conversion).toEqual({ ...conversion, unit: 'HU' })
    const localizer = file([...rule, imageType('ORIGINAL\\PRIMARY\\LOCALIZER')])
    expect((await component(localizer))?.conversion).toEqual(conversion)
    const energy = file([...rule, text(dicomTag.multiEnergyCtAcquisition, 'CS', 'YES')])
    expect((await component(energy))?.conversion).toEqual(conversion)
    expect((await component(file(rule, { kind: 'MR' })))?.conversion).toEqual(conversion)
    // US means unspecified, and another word is not a unit that readers know.
    for (const type of ['US', 'US\\MR', 'ACME'])
      expect((await component(file(rescale(1, -1024, type))))?.conversion).toEqual(conversion)
  })

  it('takes the unit of PET from Units', async () => {
    const unit = async (units: string) =>
      (
        await component(
          file([...rescale(2.5, 0), text(dicomTag.units, 'CS', units)], { kind: 'PT' }),
        )
      )?.conversion?.unit
    expect(await unit('BQML')).toBe('Bq/ml')
    expect(await unit('CNTS')).toBe('counts')
    expect(await unit('GML')).toBe('g/ml')
    expect(await unit('PROPCNTS')).toBeUndefined()
  })

  it('marks Pixel Padding Value as missing in each form that files use', async () => {
    const padding = (vr: 'US' | 'SS', ...values: number[]): DicomWriteElement => ({
      tag: dicomTag.pixelPaddingValue,
      vr,
      value: vr === 'SS' ? dicomInt16Bytes(...values) : dicomUInt16Bytes(...values),
    })
    const marker = async (element: DicomWriteElement, made?: Made) =>
      (await open(file([element], made))).descriptor.noDataValue
    expect(await marker(padding('SS', -2000))).toBe(-2000)
    expect(await marker(padding('US', 63536))).toBe(-2000)
    expect(await marker(padding('US', 63536), { signed: false })).toBe(63536)
    expect(await marker(padding('SS', -2000), { signed: false })).toBe(63536)
    // 12-bit samples: with the sign in the upper bits, and without it.
    expect(await marker(padding('SS', -2000), { bitsStored: 12 })).toBe(-2000)
    expect(await marker(padding('US', 2096), { bitsStored: 12 })).toBe(-2000)
    // No sample of this file can hold the number.
    expect(await marker(padding('US', 5000), { bitsStored: 12 })).toBeUndefined()
    expect(await marker(padding('SS'))).toBeUndefined()

    const bytes = file([padding('SS', -999), ...rescale(0.5, -20, 'HU')], {
      samples: [-999, 100, 276],
    })
    const { dataset, descriptor } = await open(bytes)
    expect(descriptor.noDataValue).toBe(-999)
    expect(await samples(dataset)).toEqual([-999, 100, 276])
    // The marker is a stored number, before the rule.
    expect((await inspect(input(bytes))).datasets[0]?.noData).toBe(-999)
  })

  it('marks the numbers up to Pixel Padding Range Limit as missing', async () => {
    const limits = (value: number, limit: number) => [
      { tag: dicomTag.pixelPaddingValue, vr: 'SS' as const, value: dicomInt16Bytes(value) },
      { tag: dicomTag.pixelPaddingRangeLimit, vr: 'SS' as const, value: dicomInt16Bytes(limit) },
    ]
    const made = { samples: [-2000, -1500, -1000, -999, 40] }
    for (const [value, limit] of [
      [-2000, -1000],
      [-1000, -2000],
    ] as const) {
      const { dataset, descriptor } = await open(file(limits(value, limit), made))
      expect(descriptor).toMatchObject({ noDataValue: value, noDataRange: [-2000, -1000] })
      const missing = scalarNoData(descriptor)
      expect((await samples(dataset)).filter((sample) => usableScalar(sample, missing))).toEqual([
        -999, 40,
      ])
    }
    const bytes = file(limits(-2000, -1000), made)
    expect((await inspect(input(bytes))).datasets[0]?.noDataRange).toEqual([-2000, -1000])
    expect((await open(file(limits(-2000, -2000)))).descriptor.noDataRange).toBeUndefined()
  })

  it('shows dark and light in MONOCHROME1 and keeps padding black', async () => {
    const bytes = file(
      [
        { tag: dicomTag.pixelPaddingValue, vr: 'SS', value: dicomInt16Bytes(-10) },
        { tag: dicomTag.pixelPaddingRangeLimit, vr: 'SS', value: dicomInt16Bytes(-8) },
        ...rescale(2, -5, 'HU'),
      ],
      { photometric: 'MONOCHROME1', samples: [-10, -9, -8, 0, 50, 100] },
    )
    const padding = await readPoint(input(bytes), { x: 1, y: 0 })
    expect(padding.valid).toBe(false)
    expect(padding).not.toHaveProperty('described')
    expect(JSON.parse((await extract(input(bytes))).sidecar)).toMatchObject({
      noDataValue: -10,
      noDataRange: [-10, -8],
    })
    const result = await preview(input(bytes), { format: 'png' })
    expect(result.display).toMatchObject({ finite: 3, min: -5, max: 195, unit: 'HU' })
    const image = await createImageLibrary([pngCodec]).open(result.bytes)
    const { data } = await image.convertPixelFormat({ format: 'rgb8' }).toRaw()
    expect([...data.filter((_, i) => i % 3 === 0)]).toEqual([0, 0, 0, 255, 127, 0])
  })

  it('says that 0 is white', async () => {
    const bytes = file([], { photometric: 'MONOCHROME1' })
    expect(await component(bytes)).toMatchObject({ whiteIsZero: true })
    expect((await inspect(input(bytes))).datasets[0]?.components).toEqual([
      { kind: 'intensity', whiteIsZero: true },
    ])
    expect(await component(file())).not.toHaveProperty('whiteIsZero')
  })
})

describe('DICOM frames and functional groups', () => {
  const frames = { kind: 'enhancedCT', frames: 3, samples: [1, 2, 3, 4, 5, 6] } as const
  const perFrame = (...groups: DicomWriteElement[][]) =>
    sequence(dicomTag.perFrameFunctionalGroupsSequence, ...groups)
  const shared = (...group: DicomWriteElement[]) =>
    sequence(dicomTag.sharedFunctionalGroupsSequence, group)

  it('states one rule when all frames agree', async () => {
    const conversion = { scale: 2, offset: -1000, unit: 'HU' }
    const rule = [transformed(2, -1000, 'HU')]
    for (const groups of [shared(...rule), perFrame(rule, rule, rule)]) {
      const { descriptor } = await open(file([groups], frames))
      expect(descriptor.components[0]?.conversion).toEqual(conversion)
      expect(descriptor.axes.some(({ entries }) => entries)).toBe(false)
    }
  })

  it('states a rule for each frame when they differ', async () => {
    const bytes = file(
      [
        shared(transformed(2, 5, 'HU')),
        perFrame([transformed(1, 0, 'HU')], [], [transformed(3, 7)]),
      ],
      frames,
    )
    const { dataset, descriptor, metadata } = await open(bytes)
    expect(descriptor.components[0]).not.toHaveProperty('conversion')
    expect(descriptor.components[0]).not.toHaveProperty('unit')
    expect(metadata.storedValueTransformConflict).toBe('inhomogeneous')
    const rules = [
      { scale: 1, offset: 0, unit: 'HU' },
      { scale: 2, offset: 5, unit: 'HU' },
      { scale: 3, offset: 7 },
    ]
    expect(descriptor.axes.find(({ id }) => id === 'frame')?.entries).toEqual(
      rules.map((conversion) => ({ conversion })),
    )
    const { datasets } = await inspect(input(bytes))
    expect(datasets[0]?.components).toEqual([{ kind: 'intensity' }])
    for (const [frame, conversion] of rules.entries()) {
      const fixedIndices = [{ axisId: 'frame', index: frame }]
      expect(resolveScientificPlaneComponents(descriptor, fixedIndices)).toMatchObject([
        { id: 'intensity', conversion },
      ])
      expect(await samples(dataset, fixedIndices)).toEqual([2 * frame + 1, 2 * frame + 2])
      const at = { at: { frame } }
      const point = await readPoint(input(bytes), { ...at, x: 0, y: 0 })
      expect(point).toMatchObject({
        value: 2 * frame + 1,
        conversion,
        described: (2 * frame + 1) * conversion.scale + conversion.offset,
      })
      const { npy, sidecar, ...stated } = await extract(input(bytes), at)
      expect(stated).toMatchObject({ conversion })
      expect(JSON.parse(sidecar)).toMatchObject({ components: [{ conversion }] })
      expect(npy.length).toBeGreaterThan(4)
    }
  })

  it('says that a Modality LUT or a real world mapping is not applied', async () => {
    const lut = sequence(dicomTag.modalityLutSequence, [
      { tag: 0x0028_3002, vr: 'US', value: dicomUInt16Bytes(2, 0, 16) },
      text(0x0028_3004, 'LO', 'OD'),
      { tag: 0x0028_3006, vr: 'US', value: dicomUInt16Bytes(7, 9) },
    ])
    const table = await open(file([lut]))
    expect(table.descriptor.components[0]).toMatchObject({ valueTable: 'not-applied' })
    expect(await samples(table.dataset)).toEqual([100, 101, 276])
    expect((await inspect(input(file([lut])))).datasets[0]?.components).toEqual([
      { kind: 'intensity', valueTable: 'not-applied' },
    ])
    const mapping = sequence(dicomTag.realWorldValueMappingSequence, [
      text(0x0040_9210, 'LO', 'ADC'),
    ])
    for (const [extra, made] of [
      [mapping, {}],
      [shared(mapping), frames],
      [perFrame([mapping], [], []), frames],
    ] as const) {
      const { descriptor } = await open(file([extra, ...rescale(2, -5, 'HU')], made))
      expect(descriptor.components[0]).toMatchObject({
        valueTable: 'not-applied',
        conversion: { scale: 2, offset: -5, unit: 'HU' },
      })
    }
    expect(await component(file())).not.toHaveProperty('valueTable')
  })
})

describe('DICOM series of PET slices', () => {
  const slice = (z: number, slope: number, units = 'BQML', padding = -5) =>
    file(
      [
        text(dicomTag.units, 'CS', units),
        ...rescale(slope, 0),
        { tag: dicomTag.pixelPaddingValue, vr: 'SS', value: dicomInt16Bytes(padding) },
        text(0x0020_000d, 'UI', '1.2.3.91'),
        text(0x0020_000e, 'UI', '1.2.3.92'),
        decimal(dicomTag.imagePositionPatient, 0, 0, 3 * z),
        decimal(dicomTag.imageOrientationPatient, 1, 0, 0, 0, 1, 0),
        text(dicomTag.frameOfReferenceUid, 'UI', '1.2.3.93'),
        decimal(dicomTag.pixelSpacing, 1, 1),
      ],
      { kind: 'PT', samples: [10 * z, 10 * z + 1], instance: z + 1 },
    )
  const series = async (...slices: Uint8Array[]) => {
    const names = slices.map((_, i) => `${i}.dcm`)
    const at = (i: number) => new MemorySource(slices[i] ?? new Uint8Array())
    const document = await createDicomSeriesReader({ fileNames: names.slice(1) }).open({
      primary: { id: '0.dcm', source: at(0) },
      companions: {
        resolve: async (request) => {
          const i = request.kind === 'relative-name' ? names.indexOf(request.name) : -1
          return i < 0 ? undefined : { id: names[i] ?? '', source: at(i) }
        },
      },
    })
    return document.openDataset('volume')
  }

  it('states a rule for each slice, in the order of the slices', async () => {
    const volume = await series(slice(2, 0.25), slice(0, 2.5), slice(1, 0.5))
    const { axes, capabilities, components, noDataValue } = volume.descriptor
    const rule = (scale: number) => ({ conversion: { scale, offset: 0, unit: 'Bq/ml' } })
    expect(axes[0]).toMatchObject({ id: 'z', entries: [rule(2.5), rule(0.5), rule(0.25)] })
    expect(components[0]).not.toHaveProperty('conversion')
    expect(noDataValue).toBe(-5)
    // A plane across the slices would mix the rules.
    expect(capabilities.planeReads).toEqual({ kind: 'ordered-axis-pairs', pairs: [['x', 'y']] })
    const plane = sliceScientificVolume(volume, {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'z', index: 1 }],
    })
    expect(plane.descriptor.components[0]).toMatchObject(rule(0.5))
    expect(() =>
      projectScientificVolume(volume, {
        displayAxes: ['x', 'y'],
        fixedIndices: [],
        axis: 'z',
        mode: 'max',
      }),
    ).toThrow('different rules')
    expect(await samples(volume, [{ axisId: 'z', index: 2 }])).toEqual([20, 21])
  })

  it('states one rule for equal slopes and refuses slices of other quantities', async () => {
    const { axes, capabilities, components } = (await series(slice(0, 2), slice(1, 2))).descriptor
    expect(components[0]?.conversion).toEqual({ scale: 2, offset: 0, unit: 'Bq/ml' })
    expect(axes[0]).not.toHaveProperty('entries')
    expect(capabilities.planeReads).toMatchObject({ pairs: { length: 3 } })
    await expect(series(slice(0, 2), slice(1, 2, 'CNTS'))).rejects.toThrow('units')
    await expect(series(slice(0, 2), slice(1, 2, 'BQML', -6))).rejects.toThrow('Padding')
  })
})

describe('openImage and convert on DICOM files', () => {
  const padded = file(
    [
      { tag: dicomTag.pixelPaddingValue, vr: 'SS', value: dicomInt16Bytes(-10) },
      { tag: dicomTag.pixelPaddingRangeLimit, vr: 'SS', value: dicomInt16Bytes(-8) },
      ...rescale(2, -5, 'HU'),
    ],
    { samples: [-10, -9, -8, 0, 50, 100, -11, -7] },
  )
  const none = Number.NaN

  it('leaves out the whole range of padding', async () => {
    const { data, components, report } = await openImage(input(padded)).pixels()
    expect([...data]).toEqual([none, none, none, -5, 95, 195, -27, -19])
    expect(components[0]).toMatchObject({ unit: 'HU' })
    expect(report).toContain('Values = 2 x number - 5, in HU.')
    expect(report).toContain('Numbers in the file from -10 to -8 count as missing.')
    const { bytes } = await convert(input(padded), { format: 'npy' })
    expect(Array.from(readNpy(bytes).data)).toEqual([...data])

    const stored = await openImage(input(padded), { stored: true }).pixels()
    expect([...stored.data]).toEqual([-10, -10, -10, 0, 50, 100, -11, -7])
    expect(stored.report).toContain('from -10 to -8 count as missing and are -10 here.')
  })

  it('applies the rule of each frame, also along the axis', async () => {
    const group = (...rules: DicomWriteElement[]) => rules
    const bytes = file(
      [
        sequence(
          dicomTag.perFrameFunctionalGroupsSequence,
          group(transformed(1, 0, 'HU')),
          group(transformed(2, 5, 'HU')),
          group(transformed(0.001, 20_000, 'HU')),
        ),
      ],
      { kind: 'enhancedCT', frames: 3, samples: [1, 2, 3, 4, 5, 6] },
    )
    const right = [
      [1, 2],
      [11, 13],
      [20_000.005, 20_000.006],
    ]
    for (const [frame, values] of right.entries()) {
      const { data, sampleType } = await openImage(input(bytes), { at: { frame } }).pixels()
      expect([...data]).toEqual(values)
      // The last frame needs float64, and all frames have one type.
      expect(sampleType).toBe('float64')
    }
    const all = openImage(input(bytes), { at: { frame: 'all' } })
    const { data, report } = await all.project({ method: 'maximum' }).pixels()
    expect([...data]).toEqual(right[2])
    expect(report).toContain('Values = number, in HU. Other planes have a rule of their own.')

    const program = { version: 1, steps: [{ statistics: {} }] } as const
    const table = await runMany(new File([Uint8Array.from(bytes)], 'scan.dcm'), program, {
      each: 'frame',
    })
    expect(table.rows().map(({ max }) => max)).toEqual(right.map((values) => values[1]))
  })

  it('says that a table of the file is not applied', async () => {
    const lut = sequence(dicomTag.modalityLutSequence, [
      { tag: 0x0028_3002, vr: 'US', value: dicomUInt16Bytes(2, 0, 16) },
      text(0x0028_3004, 'LO', 'OD'),
      { tag: 0x0028_3006, vr: 'US', value: dicomUInt16Bytes(7, 9) },
    ])
    const { data, report } = await openImage(input(file([lut]))).pixels()
    expect([...data]).toEqual([100, 101, 276])
    expect(report).toContain(
      'The file also has a table for the values of its numbers. It is not applied.',
    )
  })
})
