import type { ScientificDatasetDescriptor } from './dataset.ts'

// A missing channel changes both a peak sum and the weight of its background.
// Keep the requested samples and say which ones the header calls bad.
export function bandNote(raw: unknown, bands: number, selected?: readonly number[]) {
  if (typeof raw !== 'string') return
  let index = 0,
    count = 0,
    cursor = 0
  const listed: number[] = []
  const invalid = 'Ignored invalid ENVI bbl. Supply one 0 or 1 per band in file order.'
  for (let start = 0; start <= raw.length; ) {
    const comma = raw.indexOf(',', start)
    const end = comma < 0 ? raw.length : comma
    const entry = raw.slice(start, end).trim()
    if (index >= bands || (entry !== '0' && entry !== '1')) return invalid
    if (entry === '0' && (!selected || selected[cursor] === index)) {
      if (count++ < 12) listed.push(index)
    }
    if (selected?.[cursor] === index) cursor++
    index++
    start = end + 1
  }
  if (index !== bands) return invalid
  if (count)
    return `ENVI bbl marks ${count} bad ${count === 1 ? 'band' : 'bands'} at zero-based ${count === 1 ? 'index' : 'indices'} ${listed.join(', ')}${count > listed.length ? ' and more' : ''}. ${selected ? 'The windows include these samples. Choose other windows before using the result.' : 'Check these indices before choosing windows.'}`
}

export function spectralNote(
  descriptor: ScientificDatasetDescriptor,
  selected?: readonly number[],
) {
  const wdf = descriptor.metadata?.wdf
  if (wdf && typeof wdf === 'object' && 'warning' in wdf && typeof wdf.warning === 'string')
    return wdf.warning
  const envi = descriptor.metadata?.['purejsimage:envi']
  if (envi && typeof envi === 'object' && 'fields' in envi) {
    const fields = envi.fields
    if (fields && typeof fields === 'object' && 'bbl' in fields)
      return bandNote(
        fields.bbl,
        descriptor.axes.find((a) => a.id === 'channel')?.length ?? 0,
        selected,
      )
  }
}
