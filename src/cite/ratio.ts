import { throwIfAborted } from '../abort.ts'
import { identifyResources } from '../analysis/measurements/identify.ts'
import { placeQuestion, type RatioPlace, scanPlaces } from '../analysis/measurements/places.ts'
import { resolveQuestion } from '../analysis/measurements/question.ts'
import { measurementJson } from '../analysis/measurements/request.ts'
import { acquireMeasurement, withResourceSessions } from '../analysis/measurements/session.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { companionSet } from '../inspect/source.ts'
import { spectralNote } from '../scientific/spectral-notes.ts'
import type { Known } from './cite.ts'
import { identify, type OpenedFile } from './host.ts'
import { byName, exact } from './measurement.ts'
import { madeBy } from './page.ts'
import type {
  Citation,
  CiteAnswer,
  CitedPicture,
  PictureOptions,
  ReopenedCitation,
} from './types.ts'

type Scan = Awaited<ReturnType<typeof scanPlaces>>
export interface RatioPlaces extends Omit<Scan, 'traces' | 'centers' | 'missingSamples'> {
  readonly warnings: readonly string[]
  /** The spectra of `rows`, with a column for each. */
  readonly csv?: string
  /** One two-column table per match, in the order of rows. */
  readonly spectraCsv?: readonly string[]
  /** Same order as rows. */
  readonly pictures: readonly CitedPicture[]
}

export function readerOf(dataset: string) {
  if (dataset === 'image') return 'wdf'
  if (dataset === 'map/0') return 'bcf'
  if (dataset === 'raster') return 'envi'
  throw invalidInput('Choose image for WDF, map/0 for BCF or raster for ENVI.')
}

async function evidence(
  file: OpenedFile,
  asked: unknown,
  { signal, limits: given = {} }: PictureOptions,
  known?: Known,
  skipPlots = false,
  isAgain = false,
) {
  const question = placeQuestion(asked)
  const spectra = question.spectra && !skipPlots
  const { maxInputBytes, maxPixels, maxDecodedBytes: _d, maxPageSteps: _s, ...limits } = given
  // Inspection also accepts larger budgets for drawing canvases.
  if (limits.maxWorkingBytes !== undefined)
    limits.maxWorkingBytes = Math.min(limits.maxWorkingBytes, 128 * 1024 * 1024)
  const { source, name } = file
  const { roi } = question.request
  if (source.size > (maxInputBytes ?? Infinity) || roi.width * roi.height > (maxPixels ?? Infinity))
    throw limitExceeded(
      'The map exceeds the input or pixel limit. Choose a smaller region or file.',
    )
  const abort = signal ? { signal } : {}
  const kind = readerOf(question.request.datasetId)
  const { options } = await file.host.resolve(abort)
  const { resolver } = companionSet(options.companions)
  const { initial, limits: budget } = await acquireMeasurement(
    { kind, source, ...(name ? { primaryName: name } : {}), companions: byName(resolver) },
    { limits, ...abort },
    'preview',
  )
  try {
    if (!('dataset' in initial) || !initial.dataset)
      throw invalidInput(initial.inspection.operations[0]?.reason ?? 'Choose a calibrated map.')
    const request = resolveQuestion(question.request, initial.dataset.descriptor.axes)
    if (request.operation !== 'peak-ratio') throw invalidInput('Choose peak-ratio.')
    const { resources, prepared } = initial.prepare(request)
    if (initial.inspection.sourceBytes > budget.maxIdentityBytes)
      throw limitExceeded('The map exceeds maxIdentityBytes. Raise the limit to cite it.')
    const axis = initial.dataset.descriptor.axes.find((a) => a.id === request.spectralAxis)
    const fits =
      axis &&
      (kind === 'bcf' ||
        axis.length * roi.width * roi.height * (kind === 'wdf' ? 4 : 2) <= budget.maxExecutionBytes)
    if (!fits && (spectra || question.reject === 'spectrum'))
      throw limitExceeded(
        'Full spectra exceed maxExecutionBytes. Choose a smaller roi or raise the limit.',
      )
    const full =
      spectra || question.reject === 'spectrum' || (!isAgain && !!fits && axis.length <= 65536)
    const identity = known?.identity ?? (await identify(file, signal))
    const data = resources.filter((r) => r.id === 'data')
    const files = (await identifyResources(data, budget, abort)).identities.flatMap(
      ({ id, identity }) =>
        identity.kind === 'content' ? [{ id, bytes: identity.size, sha256: identity.digest }] : [],
    )
    initial.meter.beginExecution()
    const scan = await withResourceSessions(resources, () =>
      scanPlaces(
        prepared.dataset,
        request,
        { ...question, spectra },
        budget.maxWorkingBytes,
        abort,
        !isAgain,
        full,
      ),
    )
    initial.meter.snapshot()
    const { selection } = prepared.specification
    if (selection.kind !== 'spectral') throw invalidInput('Choose a spectral map.')
    const warning = spectralNote(prepared.dataset.descriptor, selection.selectedIndices)
    const { centers } = selection
    const windows = {
      ...request,
      peakA: exact(request.peakA, centers),
      backgroundA: exact(request.backgroundA, centers),
      peakB: exact(request.peakB, centers),
      backgroundB: exact(request.backgroundB, centers),
    }
    const dataset = initial.inspection.datasets.findIndex((d) => d.id === request.datasetId)
    function citation(place: RatioPlace, legacy = false): Citation {
      // Earlier citations contain only the reason, without a channel or a rejection rule.
      const { sample: _sample, ...earlier } = place
      const { x, y, ratio, reason } = place
      const roi = { x, y, width: 1, height: 1 }
      const point = { ...windows, roi }
      const companions = files.length ? { files } : {}
      return {
        citation: 1,
        file: identity,
        picture: { dataset },
        size: scan.size,
        regions: [{ role: 'place', ...roi }],
        ...(ratio === null
          ? {}
          : {
              value: {
                kind: 'peak-ratio',
                value: ratio,
                unit: '1',
                samples: { valid: 1, missing: 0 },
                request: point,
                ...companions,
              },
            }),
        spectrum: {
          request: point,
          spectra: question.spectra,
          ...(question.bounds.saturation === undefined
            ? {}
            : { saturation: question.bounds.saturation }),
          ...companions,
          ...(legacy ? {} : { reject: question.reject }),
          calculation: legacy ? earlier : place,
          channels: scan.channels,
        },
        notes: [...(reason ? [reason] : []), ...(warning ? [warning] : [])],
        madeBy,
      }
    }
    const general = spectralNote(prepared.dataset.descriptor)
    const warnings = initial.inspection.warnings.filter((w) => w !== general)
    const counts = initial.inspection.bcfCounts
    if (counts && counts.spatialCounts !== counts.summedCounts)
      scan.cautions.push('Stored spectrum and map counts differ. Check the map events.')
    if (kind === 'bcf')
      warnings.push(
        'BCF coordinates are offsets from the first pixel. Check the stage origin before moving.',
      )
    if (question.bounds.saturation === undefined)
      warnings.push(
        'Only storage limits are checked for saturation. Set saturation to the detector limit if known.',
      )
    return { scan, citation, warnings }
  } finally {
    await initial.close()
  }
}

async function spectra(
  { traces, centers, rows, request, missingSamples }: Scan,
  file: OpenedFile,
  options: PictureOptions,
) {
  const pictures: CitedPicture[] = []
  if (!traces.length) return { pictures }
  const { plotter } = await import('./spectrum.ts')
  const draw = plotter(centers, request, file.platform, options)
  const spectraCsv: string[] = []
  for (const [i, counts] of traces.entries()) {
    throwIfAborted(options.signal)
    const place = rows[i]
    if (!place) throw invalidInput('Missing place of spectrum.')
    const lines = [`${request.spectralAxis},${request.unit === 'nm' ? 'sample' : 'counts'}`]
    for (let k = 0; k < counts.length; k++) {
      const value = counts[k] ?? Number.NaN
      lines.push(`${centers[k]},${value}`)
      if (missingSamples.includes(value)) counts[k] = Number.NaN
    }
    spectraCsv.push(`${lines.join('\r\n')}\r\n`)
    pictures.push(await draw(place, counts))
  }
  const lines = [
    [`${request.spectralAxis} (${request.unit})`, ...rows.map(({ x, y }) => `"${x},${y}"`)].join(
      ',',
    ),
  ]
  for (let k = 0; k < centers.length; k++) {
    let line = String(centers[k])
    for (const counts of traces) line += `,${Number.isFinite(counts[k]) ? counts[k] : ''}`
    lines.push(line)
  }
  return { pictures, spectraCsv, csv: `${lines.join('\r\n')}\r\n` }
}

export async function citeRatios(
  file: OpenedFile,
  asked: unknown,
  options: PictureOptions,
  known?: Known,
): Promise<CiteAnswer> {
  const { scan, citation, warnings } = await evidence(file, asked, options, known)
  const { traces: _t, centers: _c, missingSamples: _m, ...report } = scan
  const { rows, invalid, answer, nextOffset } = report
  const plots = await spectra(scan, file, options)
  const reason = `${answer.matches} of ${answer.visited} places match. ${answer.invalid} have no usable ratio.${nextOffset === undefined ? '' : ` Set offset to ${nextOffset} for the next places.`}`
  return {
    found: answer.matches ? 'yes' : answer.invalid ? 'unclear' : 'no',
    reason,
    places: { ...report, warnings, ...plots },
    citations: [...rows, ...invalid].map((place) => citation(place)),
    overviewTokens: 0,
    pagesWithoutWords: [],
    pagesNotRead: [],
  }
}

/** Rebuild one point, including the stored explanation when no ratio was possible. */
export async function reopenRatio(
  file: OpenedFile,
  then: Citation,
  options: PictureOptions,
  known: Known | undefined,
  unknown: readonly string[],
): Promise<ReopenedCitation> {
  const identity = known?.identity ?? (await identify(file, options.signal))
  const sameFile = identity.sha256 === then.file.sha256 && identity.bytes === then.file.bytes
  const base = {
    overviewTokens: 0,
    regions: [],
    notes: [],
    checks: { file: sameFile, value: false },
  }
  try {
    const request = then.spectrum?.request
    if (!request || typeof request !== 'object' || !('roi' in request))
      throw invalidInput('Missing point request.')
    const { saturation, reject } = then.spectrum ?? {}
    // Every valid ratio is nonnegative. Check just this point, independent of the search limit.
    const asked = {
      ...request,
      above: -1,
      reject,
      spectra: then.spectrum?.spectra,
      ...(saturation === undefined ? {} : { saturation }),
    }
    const { roi } = placeQuestion(asked).request
    if (roi.width !== 1 || roi.height !== 1) throw invalidInput('A spectrum must name one place.')
    const { scan, citation } = await evidence(
      file,
      asked,
      options,
      { identity },
      !!known || !then.value,
      true,
    )
    const place = scan.rows[0] ?? scan.invalid[0]
    if (!place) throw invalidInput('No ratio at this place.')
    const now = citation(place, reject === undefined)

    const same =
      !unknown.length &&
      measurementJson({ ...then, madeBy, file: identity }) === measurementJson(now)
    const picture =
      same && scan.traces.length ? (await spectra(scan, file, options)).pictures[0] : undefined
    return {
      ...base,
      same: same ? (sameFile ? 'yes' : 'unclear') : 'no',
      checks: { file: sameFile, value: same },
      reason: !same
        ? 'The place, calculation or samples differ. Check the citation and file.'
        : sameFile
          ? 'The same file gives the same calculation.'
          : 'The file changed. Check its origin.',
      ...(picture ? { picture } : {}),
      regions: now.regions,
      notes: now.notes,
      ...(now.value ? { value: now.value } : {}),
    }
  } catch (error) {
    throwIfAborted(options.signal)
    if (!(error instanceof ImageError)) throw error
    return { ...base, same: 'unclear', reason: `Cannot check this spectrum. ${error.message}` }
  }
}
