import type { ScientificComponentDescriptor } from '../scientific/dataset.ts'

/** The unit belongs to the samples only when CF attributes do not pack them. */
export const storedUnit = (
  unit: string | undefined,
  scale = 1,
  offset = 0,
): Pick<ScientificComponentDescriptor, 'unit' | 'conversion'> => {
  const named = unit ? { unit } : {}
  return scale === 1 && offset === 0 ? named : { conversion: { scale, offset, ...named } }
}
