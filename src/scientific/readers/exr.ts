import { asPicture } from '../../codec.ts'
import { invalidInput } from '../../errors.ts'
import type { FileOpener } from '../../inspect/formats.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../dataset.ts'
import { stripes } from '../formats/exr/blocks.ts'
import { exrChannelNames, exrChannels } from '../formats/exr/channels.ts'
import { type Channel, isExr, type Part, readHeaders } from '../formats/exr/header.ts'
import { oneTileShape } from '../plane-storage.ts'
import {
  type ArrayDocumentEntry,
  arrayDocument,
  type ScientificOpenContext,
  type ScientificReader,
} from '../reader.ts'

export const exrReaderDescriptor = Object.freeze({
  id: 'purejsimage/exr',
  version: '1.0.0',
  format: 'OpenEXR',
  extensions: Object.freeze(['exr']),
  mediaTypes: Object.freeze(['image/x-exr']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'xyc' }),
})

function dataset(context: ScientificOpenContext, p: Part, channels: Channel[]): ScientificDataset {
  const c = channels[0]
  if (!c) throw invalidInput('Empty OpenEXR channel group')
  const { sx, sy } = c
  const { x, y, width, height } = p.dataWindow
  const names = channels.map((item) => item.name)
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    sampleType: c.type === 'UINT' ? 'uint32' : 'float32',
    components: [{ id: 'value', kind: 'scalar' }],
    axes: [
      {
        id: 'x',
        kind: 'space',
        length: width / sx,
        coordinates: { type: 'linear', origin: x, step: sx },
      },
      {
        id: 'y',
        kind: 'space',
        length: height / sy,
        coordinates: { type: 'linear', origin: y, step: sy },
      },
      {
        id: 'channel',
        kind: 'channel',
        length: names.length,
        coordinates: { type: 'labels', values: names },
        entries: names.map((name) => ({ name })),
      },
    ],
    levels: p.levels.map((l, level) => ({
      level,
      axisLengths: [
        { axisId: 'x', length: l.width / sx },
        { axisId: 'y', length: l.height / sy },
        { axisId: 'channel', length: names.length },
      ],
    })),
    metadata: {
      'purejsimage:exr': {
        part: p.index,
        name: p.name,
        compression: p.mode,
        channels,
        dataWindow: p.dataWindow,
        displayWindow: p.displayWindow,
        pixelAspectRatio: p.pixelAspectRatio,
        tiled: p.tiled,
        lineOrder: p.order,
        levels: p.levels.map(({ lx, ly }) => [lx, ly]),
      },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: p.levels.length > 1,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const storage = oneTileShape(p.tw / sx, Math.ceil(p.th / sy))
  const format = { sampleType: descriptor.sampleType, channels: 1, planar: false }
  return {
    descriptor,
    ...(p.th % sy ? {} : { storage }),
    async *readPlane(request) {
      const selected = normalizeScientificPlaneReadRequest(descriptor, request)
      const level = p.levels[selected.resolutionLevel]
      const channel = channels[selected.fixedIndices[0]?.index ?? 0]
      if (!level || !channel) throw invalidInput('Unknown OpenEXR channel or level')
      for await (const block of stripes(
        context.primary.source,
        p,
        level,
        [channel],
        selected,
        storage.counts,
      ))
        yield { ...block, format }
    },
  }
}

export const exrReader: ScientificReader & FileOpener = Object.freeze<
  ScientificReader & FileOpener
>({
  descriptor: exrReaderDescriptor,
  matchesHeader: isExr,
  recognizes: isExr,
  async display(name) {
    if (name === 'exr') return (await import('../formats/exr/display.ts')).exrDisplay
  },
  async openFile(context) {
    const document = await exrReader.open(context)
    const { datasets } = document
    const channels = exrChannelNames(datasets)
    // Display needs RGB and any alpha on the full-size floating point grid.
    const full = exrChannelNames(
      datasets.filter(
        ({ descriptor }) =>
          descriptor.sampleType === 'float32' &&
          descriptor.axes.every(
            (axis) =>
              axis.kind !== 'space' ||
              (axis.coordinates?.type === 'linear' && axis.coordinates.step === 1),
          ),
      ),
    )
    const namedChannels = {
      display: ['R', 'G', 'B', 'A'].every((name) => !channels.has(name) || full.has(name)),
      single:
        datasets.length === 1 &&
        !datasets[0]?.descriptor.axes.some((axis) => axis.kind === 'channel' && axis.length > 1),
      rgb: document.metadata.parts === 1 && ['R', 'G', 'B'].every((name) => channels.has(name)),
      summary: exrChannels(datasets),
    }
    return {
      kind: 'native',
      document,
      namedChannels,
      fullRange: true,
      sampleNote: 'OpenEXR channel values before display clipping.',
    }
  },
  async probe(context: ScientificOpenContext) {
    return { confidence: isExr(await context.primary.source.read(0, 4, context)) ? 1 : 0 }
  },
  async open(context: ScientificOpenContext) {
    const parts = await readHeaders(context.primary.source, context)
    const entries: ArrayDocumentEntry[] = []
    for (const p of parts) {
      // A dataset has a single sample type and grid. Keep sparse chroma on its own grid.
      const groups = new Map<string, Channel[]>()
      for (const c of p.channels) {
        const key = `${c.type === 'UINT' ? 'uint' : 'float'}-${c.sx}x${c.sy}`
        const list = groups.get(key) ?? []
        list.push(c)
        groups.set(key, list)
      }
      for (const [key, list] of groups) {
        entries.push({
          id: `part-${p.index}-${key}`,
          name: `${p.name} (${list.map((c) => c.name).join(', ')})`,
          dataset: dataset(context, p, list),
        })
      }
    }
    const document = await arrayDocument(context, exrReaderDescriptor, entries, {
      parts: parts.length,
    })
    if (parts.length > 1) return document
    return Object.freeze({
      ...document,
      [asPicture]: async () => (await import('../formats/exr/display.ts')).exrDisplay,
    })
  },
})
