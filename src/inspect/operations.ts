import type { MeasurementRequest } from '../analysis/measurements/request.ts'
import type { MeasurementInput } from '../analysis/measurements/session.ts'
import type { Program } from '../programs/types.ts'
import { pageGrid } from '../view/page-grid.ts'
import type { Session } from './inspect.ts'
import type { SelectionOptions } from './selection.ts'
import type { InspectionOptions } from './types.ts'

type Choice = Pick<SelectionOptions, 'dataset' | 'reader' | 'frame' | 'at' | 'channel' | 'page'>
export type Operation = { readonly about: string } & (
  | { readonly name: 'statistics' | 'project'; readonly program: Program }
  | { readonly name: 'view'; readonly options: Choice & { readonly maxEdge?: number } }
  | { readonly name: 'extract'; readonly options: Choice & Pick<SelectionOptions, 'region'> }
  | {
      readonly name: 'point'
      readonly options: Choice & { readonly x: number; readonly y: number }
    }
  | { readonly name: 'cite'; readonly measure: MeasurementRequest & { readonly above: number } }
  | {
      readonly name: 'text'
      readonly options: { readonly page: number }
      /** The page is a picture. A word reader has to read it. */
      readonly scan?: true
    }
  | { readonly name: 'tables'; readonly options: { readonly page: number } }
  | {
      readonly name: 'cite'
      readonly options: {
        readonly page: number
        readonly region: NonNullable<SelectionOptions['region']>
      }
    }
  | {
      readonly name: MeasurementRequest['operation']
      readonly reader: MeasurementInput['kind']
      readonly example?: true
      readonly request: MeasurementRequest
    }
  | {
      readonly name: 'view' | 'text' | 'cite' | MeasurementRequest['operation']
      readonly reason: string
    }
)

function documentPages(
  { pages }: import('../readers/pdf.ts').PdfReport,
  /** How much of a page its pictures cover, in pixels of its grid. */
  covered: (page: number) => number,
  datasetPage?: number,
): Operation[] {
  const first =
    datasetPage === undefined
      ? pages.find((p) => !p.unsupported)
      : pages.find((p) => p.page === datasetPage)
  if (!first || first.unsupported)
    return [{ name: 'view', about: 'Draw a page.', reason: 'Choose a readable page with --page.' }]
  const { page } = first
  const words =
    datasetPage === undefined
      ? pages.find((p) => !p.unsupported && (p.text || p.hiddenText))
      : first
  const grid = first.scan ? undefined : pageGrid(first)
  const scanSide = (points: number) => Math.max(1, Math.min(256, Math.floor(points * first.scale)))
  const width = grid ? grid.width : scanSide(first.width)
  const height = grid ? Math.ceil(grid.height / 2) : scanSide(first.height)
  const size = words && pageGrid(words)
  // The text reader draws such a page to see whether the picture has more words.
  const isPicture = size && 2 * covered(words.page) > size.width * size.height
  const read: Operation[] =
    words && (words.text || words.hiddenText)
      ? [
          {
            name: 'text',
            about: isPicture
              ? 'Read stored words. A picture covers most of this page, and a note says when it has more words.'
              : 'Read stored words.',
            options: { page: words.page },
          },
          {
            name: 'tables',
            about: 'Read tables, each value with its row and heading.',
            options: { page: words.page },
          },
        ]
      : [
          {
            name: 'text',
            about: 'Read the words of a scan. The command needs Tesseract. In code pass "words".',
            options: { page },
            scan: true,
          },
        ]
  return [
    { name: 'view', about: 'Draw the whole page.', options: { page } },
    ...read,
    {
      name: 'cite',
      about:
        'Save proof of a place. For a value, use --find "VALUE", or --row "NAME" --heading "NAME", in place of --region.',
      options: { page, region: { x: 0, y: 0, width, height } },
    },
  ]
}

/** Give calls with no file names. Only the command line knows the path to print. */
export async function operations(
  { inspection: report, opened }: Session,
  options: InspectionOptions,
): Promise<Operation[]> {
  if (report.status !== 'open') return []
  const { datasets, datasetCount, pdf, layers, next } = report
  const list: Operation[] = []
  if (pdf) {
    const pictures = opened.kind === 'native' ? (opened.pdf?.pictures ?? []) : []
    list.push(
      ...documentPages(
        pdf,
        (page) =>
          pictures.reduce(
            (sum, one) =>
              one.page === page && one.region ? sum + one.region.width * one.region.height : sum,
            0,
          ),
        options.page ?? (options.dataset === undefined ? undefined : datasets[0]?.pdf?.page),
      ),
    )
    if (options.dataset === undefined) return list
  }
  if (opened.kind === 'native') {
    const id = opened.document.reader.id
    if (
      id === 'purejsimage/wdf' ||
      id === 'purejsimage/envi' ||
      id === 'purejsimage/bcf' ||
      id === 'purejsimage/geo/sentinel2'
    ) {
      const { measurement } = await import('./measurement.ts')
      const entry = measurement(opened.document, report, options.dataset)
      if (entry) list.push(entry)
      if (entry && 'request' in entry && entry.request.operation === 'peak-ratio')
        list.push({
          name: 'cite',
          about:
            'List places above a ratio with positions and spectra. Set the windows and the limit and remove --example. Add "order":"highest","take":3 for the three highest and "reject":"spectrum","saturation":65535 to leave out clipped spectra. For all matches as CSV, give this JSON to run --request with --output DIR.',
          measure: { ...entry.request, above: 1.5 },
        })
    }
  }
  const layer = layers?.items.find(
    (item) =>
      item.dataset !== undefined &&
      datasets.some((d) => d.index === item.dataset && d.operations.includes('preview')),
  )
  const map =
    opened.kind === 'native' && opened.document.reader.id === 'purejsimage/bcf'
      ? datasets.find(
          (d) => d.axes.some((a) => a.id === 'energy') && d.operations.includes('preview'),
        )
      : undefined
  const selected =
    options.dataset ??
    map?.index ??
    layer?.dataset ??
    datasets.find((d) => d.role === 'main' && d.operations.includes('preview'))?.index
  const dataset =
    selected === undefined
      ? datasets.find((d) => d.operations.includes('preview'))
      : datasets.find((d) => d.index === selected)
  if (!dataset?.operations.includes('preview') || (!next && !pdf)) {
    if (!list.length && report.message)
      list.push({
        name: 'view',
        about: 'Show the image.',
        reason: 'Choose a readable plane within the limits shown by inspect.',
      })
    return list
  }
  const { index, plane, axes, width, height } = dataset
  const extra = axes.filter((axis) => axis.length > 1 && !plane?.includes(axis.id))
  const choice: Choice = {
    ...(options.reader ? { reader: options.reader } : {}),
    ...(datasetCount > 1 || options.dataset !== undefined ? { dataset: index } : {}),
    ...(report.image && (dataset.frames ?? 1) > 1 ? { frame: 0 } : {}),
    ...(extra.length ? { at: Object.fromEntries(extra.map((axis) => [axis.id, 0])) } : {}),
  }
  const about =
    layer?.dataset === index
      ? `Show layer ${layer.index}.`
      : choice.frame === 0
        ? 'Show the first frame.'
        : 'Show the image.'
  // A tiny plane needs few tokens even when the viewer enlarges it.
  const small = width && height && Math.max(width, height) <= 128 && !report.image
  list.push({ name: 'view', about, options: small ? { ...choice, maxEdge: 256 } : choice })
  const program: Program = {
    version: 1,
    ...(Object.keys(choice).length ? { open: choice } : {}),
    steps: [{ statistics: {} }],
  }
  list.push({ name: 'statistics', about: 'Range and mean.', program })
  const depth = extra.find((axis) => axis.id === 'z')
  if (depth && dataset.components?.length === 1) {
    list.push({
      name: 'project',
      about: `Measure the maximum projection of ${depth.length} depth planes.`,
      program: {
        version: 1,
        open: { ...choice, at: { ...choice.at, z: 'all' } },
        steps: [{ project: { axis: 'z', method: 'maximum' } }, { statistics: {} }],
      },
    })
  }
  if (dataset.operations.includes('point') && width && height)
    list.push({
      name: 'point',
      about: 'Read the center sample.',
      options: { ...choice, x: Math.floor(width / 2), y: Math.floor(height / 2) },
    })
  if (dataset.operations.includes('extract') && width && height) {
    const region =
      width * height > 1024 * 1024
        ? { x: 0, y: 0, width: Math.min(width, 512), height: Math.min(height, 512) }
        : undefined
    list.push({
      name: 'extract',
      about: region
        ? 'Save samples from the upper left as a NumPy array.'
        : 'Save the samples as a NumPy array.',
      options: region ? { ...choice, region } : choice,
    })
  }
  return list.slice(0, 6)
}
