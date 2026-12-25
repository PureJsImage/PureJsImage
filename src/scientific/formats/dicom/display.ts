import type { SampleDisplay } from '../../sample-display.ts'
import type { DicomDataset } from './elements.ts'
import { type DicomLookupTable, dicomColorTable } from './lookup-table.ts'
import type { createDicomTechnicalMetadata } from './metadata.ts'
import type { DicomPixelDescription } from './pixel-description.ts'
import { type DicomVoi, dicomDisplayWindow } from './presentation.ts'

/**
 * The windows along an axis, one for each position, or a single one for all of them. A plane that
 * crosses positions with different windows has none.
 */
export function dicomWindows(
  voi: readonly (DicomVoi | undefined)[],
  { photometricInterpretation }: Pick<DicomPixelDescription, 'photometricInterpretation'>,
  { axis, whole, part }: { readonly axis: string; readonly whole: string; readonly part: string },
  modality?: DicomLookupTable,
): SampleDisplay | undefined {
  const inverted = photometricInterpretation === 'MONOCHROME1'
  const [first] = voi
  const single = voi.length === 1
  const at = (one: DicomVoi | undefined) =>
    one && dicomDisplayWindow(one, { modality, inverted, of: single ? whole : part })
  if (!voi.some((one) => one?.presets || one?.table))
    return voi.some((one) => one?.damaged)
      ? { note: `The window of ${whole} is damaged. Pictures do not use it.` }
      : undefined
  return {
    window: (fixed) =>
      at(single ? first : voi[fixed.find(({ axisId }) => axisId === axis)?.index ?? -1]),
  }
}

/** What the file says about how it is shown. */
export function dicomDisplay(
  { elements }: DicomDataset,
  pixels: DicomPixelDescription,
  {
    voi,
    modalityLut,
    modalityTable,
  }: Pick<ReturnType<typeof createDicomTechnicalMetadata>, 'modalityLut' | 'modalityTable' | 'voi'>,
): SampleDisplay | undefined {
  const { photometricInterpretation, samplesPerPixel, bitsAllocated, bitsStored } = pixels
  if (samplesPerPixel === 3) {
    // Often 12 bits in 16. White is then 4095.
    const white = 2 ** bitsStored - 1
    return bitsAllocated === 16 && bitsStored < 16
      ? { ranges: Array.from({ length: 3 }, () => [0, white] as const) }
      : undefined
  }
  if (photometricInterpretation === 'PALETTE COLOR') {
    const colorTable = dicomColorTable(elements)
    return colorTable
      ? { colorTable }
      : {
          note: 'The color table of the file is missing or damaged. Pictures show the positions in it as gray.',
        }
  }
  // Without its table, nothing is known about the values that the window is for.
  if (!photometricInterpretation.startsWith('MONOCHROME') || (modalityLut && !modalityTable)) return
  const names = { axis: 'frame', whole: 'the file', part: 'this frame' }
  return dicomWindows(voi, pixels, names, modalityTable)
}
