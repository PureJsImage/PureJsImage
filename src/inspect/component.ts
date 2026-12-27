import { invalidInput, limitExceeded } from '../errors.ts'
import { rasterSampleBytes } from '../sample-bytes.ts'
import type { ScientificDataset, ScientificSpatialReference } from '../scientific/dataset.ts'
import { sampleDisplay } from '../scientific/sample-display.ts'
import { validateRasterBlock } from '../scientific/samples.ts'
import type { Session } from './inspect.ts'
import { type NativeSelection, type SelectionOptions, selectedDataset } from './selection.ts'

/** Keep one component, including its exact bit pattern and its own missing value. */
function oneComponent(dataset: ScientificDataset, index: number, limit: number): ScientificDataset {
  const { descriptor } = dataset
  const component = descriptor.components[index]
  if (!Number.isSafeInteger(index) || !component)
    throw invalidInput(`Choose a "component" from 0 through ${descriptor.components.length - 1}.`)
  const channels = descriptor.components.length
  if (channels === 1) return dataset
  const bytes = rasterSampleBytes(descriptor.sampleType)
  function spatial(reference?: ScientificSpatialReference) {
    if (reference?.noData?.kind !== 'components') return {}
    const value = reference.noData.values[index]
    if (value === undefined) throw invalidInput('Missing no-data value for this component.')
    return { spatialReference: { ...reference, noData: { kind: 'scalar' as const, value } } }
  }
  const own = {
    ...descriptor,
    components: [component],
    ...spatial(descriptor.spatialReference),
    levels: descriptor.levels.map((level) => ({ ...level, ...spatial(level.spatialReference) })),
  }
  const { onceRead } = sampleDisplay.get(descriptor) ?? {}
  if (onceRead) sampleDisplay.set(own, { onceRead })
  return {
    descriptor: own,
    async *readPlane(request) {
      for await (const block of dataset.readPlane(request)) {
        try {
          const { width, height, x, y, data, format } = block
          const { planeStride } = validateRasterBlock(block)
          if (format.channels !== channels || format.sampleType !== descriptor.sampleType)
            throw invalidInput('The component layout changed during reading.')
          const stride = width * bytes
          if (stride > limit) throw limitExceeded('Choose a narrower region for this component.')
          const step = format.planar ? bytes : bytes * channels
          const start = index * (format.planar ? planeStride : bytes)
          for (let row = 0; row < height; row++) {
            const output = new Uint8Array(stride)
            for (let i = 0, j = start + row * block.stride; i < stride; j += step)
              for (let k = 0; k < bytes; k++) output[i++] = data[j + k] ?? 0
            yield {
              x,
              y: y + row,
              width,
              height: 1,
              stride,
              data: output,
              format: { sampleType: format.sampleType, channels: 1, planar: false },
            }
          }
        } finally {
          block.release?.()
        }
      }
    },
  }
}

/** What reading a plane showed about its samples. */
export function readNotes({ dataset, request }: NativeSelection): string[] {
  const note = sampleDisplay.get(dataset.descriptor)?.onceRead?.(request.fixedIndices)
  return note ? [note] : []
}

/** Native inspection reads keep one component here. Programs use the component block. */
export async function selectedSamples(session: Session, options: SelectionOptions) {
  const dataset = await selectedDataset(session, options)
  if (options.component === undefined) return dataset
  return oneComponent(dataset, options.component, session.inspection.limits.maxWorkingBytes)
}
