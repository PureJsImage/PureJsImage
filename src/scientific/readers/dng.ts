import { asPicture, type PictureOf } from '../../codec.ts'
import { isTiff } from '../../codecs/tiff-signature.ts'
import type { FileOpener } from '../../inspect/formats.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../dataset.ts'
import { header, isDng } from '../formats/dng/header.ts'
import { bands } from '../formats/dng/rows.ts'
import { arrayDocument, type ScientificOpenContext, type ScientificReader } from '../reader.ts'

export const dngReaderDescriptor = Object.freeze({
  id: 'purejsimage/dng',
  version: '1.0.0',
  format: 'DNG',
  extensions: Object.freeze(['dng']),
  mediaTypes: Object.freeze(['image/x-adobe-dng']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'xyc' }),
})

export const dngReader: ScientificReader & FileOpener = Object.freeze<
  ScientificReader & FileOpener
>({
  descriptor: dngReaderDescriptor,
  matchesHeader: isTiff,
  recognizes: (header, context) => isTiff(header) && isDng(context.primary.source, context),
  async display(name, state) {
    if (!['dng', 'dng-raw', 'dng-preview'].includes(name)) return
    state.selected = { id: `purejsimage/codecs/${name}`, format: 'DNG', version: '1' }
    const { dngDisplay } = await import('../formats/dng/display.ts')
    return dngDisplay(name === 'dng-raw' ? 'raw' : name === 'dng-preview' ? 'preview' : 'auto')
  },
  async openFile(context, state) {
    const result = await openDng(context)
    state.note =
      'Use openImage(file) for the camera preview or a developed picture. Use openImage({ file, dataset: 0 }) for sensor values.'
    return {
      kind: 'native',
      ...result,
      fullRange: true,
      sampleNote: 'DNG sensor values in stored coordinates.',
    }
  },
  async probe(context: ScientificOpenContext) {
    return { confidence: (await isDng(context.primary.source, context)) ? 1 : 0 }
  },
  async open(context: ScientificOpenContext) {
    return (await openDng(context)).document
  },
})

export async function openDng(context: ScientificOpenContext) {
  const d = await header(context.primary.source, context)
  const { width, height, channels, float, info } = d
  const axes = [
    {
      id: 'x',
      kind: 'space' as const,
      coordinates: { type: 'linear', origin: 0, step: 1 },
      length: width,
    },
    {
      id: 'y',
      kind: 'space' as const,
      coordinates: { type: 'linear', origin: 0, step: 1 },
      length: height,
    },
  ]
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    sampleType: float ? 'float32' : 'uint16',
    components: [{ id: 'value', kind: 'scalar' }],
    axes:
      channels === 1
        ? axes
        : [
            ...axes,
            {
              id: 'channel',
              kind: 'channel',
              length: 3,
              coordinates: { type: 'labels', values: ['R', 'G', 'B'] },
              entries: ['R', 'G', 'B'].map((name) => ({ name })),
            },
          ],
    levels: [
      {
        level: 0,
        axisLengths: [
          { axisId: 'x', length: width },
          { axisId: 'y', length: height },
          ...(channels === 1 ? [] : [{ axisId: 'channel', length: 3 }]),
        ],
      },
    ],
    metadata: { 'purejsimage:dng': info },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const format = { sampleType: descriptor.sampleType, channels: 1, planar: false }
  const dataset: ScientificDataset = {
    descriptor,
    async *readPlane(request) {
      const r = normalizeScientificPlaneReadRequest(descriptor, request)
      const { width, x } = r
      const channel = r.fixedIndices[0]?.index ?? 0
      const stride = width * (float ? 4 : 2)
      for await (const { out, y, height } of bands(d, r)) {
        const data = new Uint8Array(stride * height)
        const view = new DataView(data.buffer)
        for (let i = 0, k = channel; i < height * width; i++, k += channels) {
          if (float) view.setFloat32(i * 4, out[k] ?? 0)
          else view.setUint16(i * 2, out[k] ?? 0)
        }
        yield { data, format, x, y, width, height, stride }
      }
    },
  }
  const document = await arrayDocument(
    context,
    dngReaderDescriptor,
    [{ id: 'raw', name: 'Raw samples', dataset }],
    { dng: info },
  )
  const upright = ({ width, height }: { width: number; height: number }) =>
    info.orientation >= 5 ? { width: height, height: width } : { width, height }
  const picture: PictureOf = async (fits) => {
    const { dngDisplay } = await import('../formats/dng/display.ts')
    return dngDisplay('auto', fits && ((copy) => fits(upright(copy), upright(info.crop))))
  }
  return { document: Object.freeze({ ...document, [asPicture]: picture }), dng: info }
}
