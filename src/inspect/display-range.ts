import { countValues, displayRange } from '../blocks/shared/histogram.ts'
import { invalidInput } from '../errors.ts'
import type {
  NormalizedScientificPlaneReadRequest,
  ScientificDataset,
} from '../scientific/dataset.ts'
import { readScalarStrips } from '../scientific/scalar-strips.ts'

export { renderPreview, reversedColors } from '../scientific/render.ts'

/** Match the black and white points of a program, with one bounded histogram. */
export async function programRange(
  dataset: ScientificDataset,
  request: NormalizedScientificPlaneReadRequest,
) {
  const { sampleType } = dataset.descriptor
  const histogram = countValues([{ channel: 0, missing: [] }], /^u?int(8|16)$/u.test(sampleType))
  for await (const strip of readScalarStrips(dataset, request)) {
    for (let row = 0; row < strip.height; row++) {
      const start = row * strip.rowStrideElements
      histogram.add?.({
        ...strip,
        y: strip.y + row,
        height: 1,
        channels: 1,
        stride: strip.width,
        data: strip.data.subarray(start, start + strip.width),
      })
    }
  }
  const counts = await histogram.finish()
  if (!counts.total) throw invalidInput('Scientific plane contains no finite display samples')
  const [min, max] = displayRange(counts)
  return { min, max, total: counts.total }
}
