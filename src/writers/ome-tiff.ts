import type { SampleType } from '../engine/types.ts'
import { unsupportedOperation } from '../errors.ts'
import type { SampleWriter, WrittenAxis, WrittenImage } from '../programs/writer.ts'
import type { ImageSink } from '../sink.ts'
import { omeChanges, stackAxes, unevenChanges } from './ome.ts'
import { meaningFields } from './tiff.ts'
import { pagesWriter, textField, valueFields } from './tiff-file.ts'
import { checkImage, missingMarkers, type WriterOptions } from './tiles.ts'
import { lengthUnit, pixelScale, timeUnit } from './units.ts'

const pixelTypes: Readonly<Partial<Record<SampleType, string>>> = {
  uint8: 'uint8',
  uint16: 'uint16',
  uint32: 'uint32',
  int8: 'int8',
  int16: 'int16',
  int32: 'int32',
  float32: 'float',
  float64: 'double',
}

/** OME-TIFF: one page for each plane, with axes, channels and sizes as OME-XML in the first. */
export function createOmeTiffWriter(
  sink: ImageSink,
  image: WrittenImage,
  options: WriterOptions,
): SampleWriter {
  checkImage(image)
  const values = valueFields(image, missingMarkers(image))
  const changes = omeChanges(image, 'OME-TIFF')
  const scale = pixelScale(image)
  if (scale && Math.max(Math.abs(scale.startX / scale.x), Math.abs(scale.startY / scale.y)) > 1)
    changes.push({
      code: 'POSITION_DROPPED',
      message: `The position of the image, ${scale.startX}, ${scale.startY} ${scale.unit}, is not in the file.`,
    })
  const { t, z } = stackAxes(image)
  if (!timeUnit(t?.unit)) changes.push(...unevenChanges(t, 'OME-TIFF'))
  if (!lengthUnit(z?.unit)) changes.push(...unevenChanges(z, 'OME-TIFF'))
  // OME-XML has no field for the meaning of a sample. Other programs open a page by itself.
  const fields = [...values.fields, ...meaningFields(image)]
  const first = [...fields, textField(270, omeXml(image))]
  return pagesWriter(sink, image, (plane) => (plane === 0 ? first : fields), changes, options)
}

// TIFF text is ASCII. Characters that XML forbids are left out.
const xmlText = (text: string) =>
  text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: XML 1.0 has no form for them.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|\p{Surrogate}/gu, '')
    .replace(/[&<>"\n\r\t\u0080-\u{10ffff}]/gu, (letter) => `&#${letter.codePointAt(0)};`)

type Attributes = Readonly<Record<string, string | number | undefined>>

const element = (name: string, attributes: Attributes, content = '') => {
  const list = Object.entries(attributes)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ` ${key}="${xmlText(String(value))}"`)
    .join('')
  return content ? `<${name}${list}>${content}</${name}>` : `<${name}${list}/>`
}

/** The time and the depth of every plane, unless the size of a step says it all. */
function planePositions(axes: readonly WrittenAxis[]) {
  const unitOf = ({ name, unit }: WrittenAxis) =>
    name === 't' ? timeUnit(unit) : name === 'z' ? lengthUnit(unit) : undefined
  const needed = axes.some(
    (axis) =>
      unitOf(axis) && (axis.positions || axis.start || (axis.step !== undefined && axis.step < 0)),
  )
  if (!needed) return ''
  let planes: Attributes[] = [{ TheZ: 0, TheC: 0, TheT: 0 }]
  for (const axis of axes) {
    const { name, length, start = 0, step = 0, positions } = axis
    const unit = unitOf(axis)?.symbol
    const field = name === 't' ? 'DeltaT' : 'PositionZ'
    planes = planes.flatMap((plane) =>
      Array.from({ length }, (_, i) => ({
        ...plane,
        [`The${name.toUpperCase()}`]: i,
        ...(unit ? { [field]: positions?.[i] ?? start + i * step, [`${field}Unit`]: unit } : {}),
      })),
    )
  }
  return planes.map((plane) => element('Plane', plane)).join('')
}

/** The schema fixes the order of the elements. */
function omeXml(image: WrittenImage) {
  const { width, height, channels, type, description, axes = [] } = image
  const pixelType = pixelTypes[type]
  if (!pixelType) throw unsupportedOperation(`OME-TIFF has no ${type} samples`)
  const { t, c, z } = stackAxes(image)
  // Letters from the axis that changes first. Axes that are not there may stand anywhere.
  const order = [...axes].reverse().map(({ name }) => name.toUpperCase())
  for (const letter of ['Z', 'C', 'T']) if (!order.includes(letter)) order.push(letter)

  const scale = pixelScale(image)
  const size = (axis: string, value: number | undefined, unit: string | undefined): Attributes =>
    value
      ? {
          [`PhysicalSize${axis}`]: Math.abs(value),
          // A missing unit would mean micrometers.
          [`PhysicalSize${axis}Unit`]: lengthUnit(unit)?.symbol ?? 'reference frame',
        }
      : {}
  const time = (axis: WrittenAxis | undefined): Attributes => {
    const unit = timeUnit(axis?.unit)
    return axis?.step && unit ? { TimeIncrement: axis.step, TimeIncrementUnit: unit.symbol } : {}
  }
  const planes = axes.reduce((count, axis) => count * axis.length, 1)
  const channel = (_: unknown, index: number) =>
    element('Channel', {
      ID: `Channel:0:${index}`,
      Name: c?.labels?.[index],
      SamplesPerPixel: channels,
    })
  const pixels = element(
    'Pixels',
    {
      ID: 'Pixels:0',
      DimensionOrder: `XY${order.join('')}`,
      Type: pixelType,
      BigEndian: 'false',
      Interleaved: channels > 1 ? 'true' : undefined,
      SizeX: width,
      SizeY: height,
      SizeZ: z?.length ?? 1,
      SizeC: (c?.length ?? 1) * channels,
      SizeT: t?.length ?? 1,
      ...size('X', scale?.x, scale?.unit),
      ...size('Y', scale?.y, scale?.unit),
      ...size('Z', z?.step, z?.unit),
      ...time(t),
    },
    Array.from({ length: c?.length ?? 1 }, channel).join('') +
      element('TiffData', { IFD: 0, PlaneCount: planes }) +
      planePositions(axes),
  )
  const text = description ? `<Description>${xmlText(description)}</Description>` : ''
  const schema = 'http://www.openmicroscopy.org/Schemas/OME/2016-06'
  return `<?xml version="1.0" encoding="UTF-8"?>${element(
    'OME',
    {
      xmlns: schema,
      'xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance',
      'xsi:schemaLocation': `${schema} ${schema}/ome.xsd`,
      Creator: 'PureJsImage',
    },
    element('Image', { ID: 'Image:0' }, text + pixels),
  )}`
}
