import { invalidInput } from '../../errors.ts'
import type { InstrumentArray } from './instrument-array.ts'
import { sampleCount } from './instrument-array.ts'
import { indexAxis, topLineFirst } from './microscopy-shared.ts'

export function heightField(
  width: number,
  height: number,
  stepX: number | undefined,
  stepY: number | undefined,
  unit: string,
  data: Uint8Array | Float64Array,
  type: 'float32' | 'float64' | 'uint16' | 'uint32' | 'int32' | 'int16',
  scale: number,
  layout: 'rows' | 'bottom-up' | 'columns-down' = 'rows',
): InstrumentArray {
  const n = sampleCount(width, height)
  const bytes = type === 'float64' ? 8 : type.endsWith('16') ? 2 : 4
  if (
    n * bytes > data.byteLength ||
    !Number.isFinite(scale) ||
    !scale ||
    (stepX === undefined) !== (stepY === undefined)
  )
    throw invalidInput('Invalid height field geometry or scale')
  const axis = (id: string, length: number, step: number | undefined) => {
    const base = indexAxis(id, length, 'space')
    if (step === undefined) return base
    if (!Number.isFinite(step) || step <= 0) throw invalidInput('Invalid height field step')
    return { ...base, unit, coordinates: { type: 'linear' as const, origin: 0, step } }
  }
  const y = axis('y', height, stepY)
  const axes = [axis('x', width, stepX), layout === 'rows' ? y : topLineFirst(y)]
  const result = {
    axes,
    components: [{ id: 'height', kind: 'scalar' as const, unit }],
    type,
    data,
    scale,
    ...(data instanceof Uint8Array ? { littleEndian: true } : {}),
    id: 'height',
  }
  if (layout === 'rows') return result
  return {
    ...result,
    offset: (height - 1) * (layout === 'columns-down' ? 1 : width) * bytes,
    strides: layout === 'columns-down' ? [height, -1] : [1, -width],
  }
}
