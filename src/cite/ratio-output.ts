import type { CommandHost } from '../cli/host.ts'
import { invalidInput } from '../errors.ts'
import type { CiteAnswer } from './types.ts'

/** Never replace an earlier run. Check every name before writing the first file. */
export async function ratioOutput<File>(
  host: CommandHost<File>,
  result: CiteAnswer,
  prefix: string | undefined,
  signal: AbortSignal,
  example = false,
) {
  if (!result.places) throw invalidInput('Set above, below or order to list places.')
  const { pictures, csv, spectraCsv, table, matchesCsv, warnings, ...report } = result.places
  const files = new Map<string, Uint8Array>()
  const encoder = new TextEncoder()
  const paths =
    prefix === undefined
      ? []
      : result.citations.map((citation, i) => {
          const place = citation.regions[0]
          const stem = `${prefix}place-${place?.x}-${place?.y}`
          const path = `${stem}.json`
          files.set(path, encoder.encode(`${JSON.stringify(citation)}\n`))
          const plot = pictures[i]
          if (!plot) return { citation: path }
          const picture = stem + (plot.mimeType === 'image/png' ? '.png' : '.jpg')
          files.set(picture, plot.bytes)
          const spectrum = `${stem}.csv`
          const data = spectraCsv?.[i]
          if (!data) throw invalidInput('Missing spectrum for the plot.')
          files.set(spectrum, encoder.encode(data))
          return { citation: path, picture, spectrum, tokens: plot.tokens }
        })
  const spectra = prefix !== undefined && csv ? `${prefix}spectra.csv` : undefined
  if (spectra && csv) files.set(spectra, encoder.encode(csv))
  const all = prefix !== undefined && table ? `${prefix}places.csv` : undefined
  if (all && table) files.set(all, encoder.encode(table))
  const matches = prefix !== undefined && matchesCsv ? `${prefix}matches.csv` : undefined
  if (matches && matchesCsv) files.set(matches, encoder.encode(matchesCsv))
  for (const [path, data] of files) {
    if ((await host.present(path, data)) !== 'nothing')
      throw invalidInput(`"${path}" exists. Choose a new output name.`)
  }
  for (const [path, data] of files) await host.write(path, data, false, signal)
  return {
    schemaVersion: 1,
    found: result.found,
    reason: result.reason,
    ...report,
    rows: report.rows.map((row, i) => ({ ...row, ...paths[i] })),
    invalid: report.invalid.map((row, i) => ({ ...row, ...paths[report.rows.length + i] })),
    ...(matches ? { matches } : {}),
    ...(all ? { all } : {}),
    ...(spectra ? { spectra } : {}),
    ...(example ? { example: true } : {}),
    warnings: [
      ...(example
        ? ['Example only. Replace both peaks, both backgrounds and the limit. Remove --example.']
        : []),
      ...(prefix === undefined && !example
        ? ['Add --output NEW_DIRECTORY to save all places, the spectra and the citations.']
        : []),
      ...warnings,
    ],
  }
}
