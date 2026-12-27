import { enviSampleType, readEnviHeader } from '../scientific/formats/envi.ts'
import type { ScientificOpenContext } from '../scientific/reader.ts'
import { enviReaderDescriptor } from '../scientific/readers/envi-descriptor.ts'
import { bandNote } from '../scientific/spectral-notes.ts'
import { unitField } from './describe.ts'
import type { HeaderOnly } from './discover.ts'
import type { InspectedDataset } from './types.ts'

/** What an ENVI header says when its data file is not there. */
export async function enviHeader(context: ScientificOpenContext): Promise<HeaderOnly> {
  const header = await readEnviHeader(context.primary.source, 4_194_304)
  const { samples, lines, bands, wavelength, wavelengthUnit } = header
  const dataset: InspectedDataset = {
    index: 0,
    width: samples,
    height: lines,
    channels: bands,
    sampleType: enviSampleType(header.dataType),
    axes: [
      { id: 'x', kind: 'space', length: samples, coordinates: { type: 'index' } },
      { id: 'y', kind: 'space', length: lines, coordinates: { type: 'index' } },
      {
        id: 'channel',
        kind: wavelength ? 'spectral' : 'channel',
        length: bands,
        ...unitField(wavelengthUnit),
        coordinates: wavelength
          ? { type: 'lookup', first: wavelength[0] ?? 0, last: wavelength.at(-1) ?? 0 }
          : { type: 'index' },
      },
    ],
    operations: [],
  }
  const note = bandNote(header.metadata.bbl, bands)
  return { dataset, reader: enviReaderDescriptor, ...(note ? { note } : {}) }
}
