import { createIsobmffReader, type IsobmffBox } from '../../codecs/isobmff.ts'
import { describeContainer } from '../../codecs/jpeg2000-metadata.ts'
import { ImageError } from '../../errors.ts'
import { decoderFor } from '../../host-globals.ts'
import { resolveLimits } from '../../limits.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import {
  parseXmlDocument,
  type XmlElement,
  xmlChild,
  xmlChildren,
  xmlLocalName,
} from '../../xml.ts'
import type { ScientificSpatialReference } from '../dataset.ts'
import type { ScientificOpenContext } from '../reader.ts'

const geoId = [
  0xb1, 0x4b, 0xf8, 0xbd, 0x08, 0x3d, 0x4b, 0x43, 0xa5, 0xae, 0x8c, 0xd7, 0xd5, 0xa6, 0xce, 0x03,
]

function pair(element: XmlElement | undefined) {
  const parts = element?.text.trim().split(/\s+/u)
  if (
    parts?.length !== 2 ||
    !parts.every((s) => /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/iu.test(s))
  )
    return []
  return parts.map(Number)
}

function gridOf(
  xml: string,
  width: number,
  height: number,
): ScientificSpatialReference | undefined {
  const root = parseXmlDocument(xml, { maxDepth: 24, maxElements: 512 })
  const grids: XmlElement[] = []
  function visit(element: XmlElement) {
    if (xmlLocalName(element.name) === 'RectifiedGrid') grids.push(element)
    for (const child of element.children) visit(child)
  }
  visit(root)
  const [grid] = grids
  if (grids.length !== 1 || !grid || grid.attributes.dimension !== '2') return
  const limits = xmlChild(grid, 'limits'),
    origin = xmlChild(grid, 'origin')
  const bounds = limits && xmlChild(limits, 'GridEnvelope')
  const point = origin && xmlChild(origin, 'Point')
  if (!bounds || !point) return
  const [left, top] = pair(xmlChild(bounds, 'low'))
  const [right, bottom] = pair(xmlChild(bounds, 'high'))
  if (
    (left !== 0 && left !== 1) ||
    top !== left ||
    right !== width + left - 1 ||
    bottom !== height + top - 1
  )
    return
  const name = point.attributes.srsName
  const code = Number(/^(?:urn:ogc:def:crs:EPSG::|EPSG:)(32[67]\d\d)$/iu.exec(name ?? '')?.[1])
  if (!(code % 100 >= 1 && code % 100 <= 60)) return
  const vectors = xmlChildren(grid, 'offsetVector')
  if (
    vectors.length !== 2 ||
    vectors.some((v) => v.attributes.srsName && v.attributes.srsName !== name)
  )
    return
  const [x, y] = pair(xmlChild(point, 'pos'))
  const [dx, b] = pair(vectors[0]),
    [d, dy] = pair(vectors[1])
  if (
    x === undefined ||
    y === undefined ||
    dx === undefined ||
    dy === undefined ||
    b !== 0 ||
    d !== 0 ||
    dx <= 0 ||
    dy >= 0 ||
    !Number.isFinite(x + dx * width) ||
    !Number.isFinite(y + dy * height)
  )
    return
  // GML gives the center of the first sample. The area transform starts at its upper left corner.
  return {
    crs: { kind: 'projected', authority: 'EPSG', code },
    pixelInterpretation: 'pixel-is-area',
    pixelToModel: [dx, 0, x - dx / 2, 0, dy, y - dy / 2],
  }
}

/** Read a small GMLJP2 root instance. Flag other map boxes so conversion reports the loss. */
export async function jp2Map(
  source: ImageSource,
  width: number,
  height: number,
): Promise<ScientificSpatialReference | undefined> {
  const reader = createIsobmffReader(source, 'JP2')
  const decoder = decoderFor()
  async function association(box: IsobmffBox, label: string) {
    if (box.type !== 'asoc') return
    const [first, ...rest] = await reader.boxes(box.contentStart, box.end)
    if (
      first?.type === 'lbl ' &&
      first.end - first.contentStart <= 32 &&
      decoder.decode(await reader.payload(first)).replace(/\0$/u, '') === label
    )
      return rest
  }
  let mapped = false
  try {
    for (const box of await reader.boxes(0, source.size)) {
      if (box.type === 'uuid') {
        const id = await readExactly(source, box.contentStart - 16, 16)
        if (id.every((v, i) => v === geoId[i])) mapped = true
      }
      const children = await association(box, 'gml.data')
      if (!children) continue
      mapped = true
      for (const child of children) {
        const instance = await association(child, 'gml.root-instance')
        const xml = instance?.find((entry) => entry.type === 'xml ')
        if (xml && xml.end - xml.contentStart <= 65536) {
          const ref = gridOf(
            decoder.decode(await reader.payload(xml, 65536)).replace(/\0$/u, ''),
            width,
            height,
          )
          if (ref) return ref
        }
      }
    }
  } catch (error) {
    if (!(error instanceof ImageError) || error.code !== 'INVALID_INPUT') throw error
  }
  return mapped
    ? { crs: { kind: 'unknown', name: 'JP2 map' }, pixelInterpretation: 'unspecified' }
    : undefined
}

/** Only plain eight-bit pictures can use the photo path without losing measurements. */
export async function jp2Picture(context: ScientificOpenContext) {
  const { source, name } = context.primary
  const container = await describeContainer(source, resolveLimits())
  if (
    container.captureResolution ||
    container.signed.some(Boolean) ||
    container.bitDepths.some((bits) => bits > 8) ||
    (!container.palette && container.colorSpace === 'sycc')
  )
    return false
  if (name && /\.jp2$/iu.test(name)) {
    for (const suffix of ['.j2w', '.jp2w', '.wld']) {
      const member = await context.companions?.resolve(
        { kind: 'relative-name', name: name.slice(0, -4) + suffix },
        context.signal ? { signal: context.signal } : {},
      )
      if (member) return false
    }
  }
  return (
    container.codestreamOffset === 0 || !(await jp2Map(source, container.width, container.height))
  )
}
