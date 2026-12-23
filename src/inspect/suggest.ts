import { sourceFacts } from '../codec.ts'
import { mainDatasetIndex } from '../scientific/names.ts'
import { nextStep } from './describe.ts'
import type { Opened } from './discover.ts'
import type { Inspection, InspectionOptions } from './types.ts'

/** Give a call and a command for the pictures that the full library can open. */
export function suggest(
  opened: Opened,
  options: InspectionOptions,
  reports: Pick<Inspection, 'datasets' | 'datasetCount' | 'nextDataset' | 'layers' | 'limits'>,
  issue?: string,
): Pick<Inspection, 'next' | 'message'> {
  const { dataset, reader } = options
  const { limits, datasetCount: count } = reports
  const id =
    opened.kind === 'native'
      ? opened.document.reader.id
      : `purejsimage/codecs/${opened.codec.format}`
  const main =
    dataset !== undefined
      ? undefined
      : opened.kind === 'native'
        ? mainDatasetIndex(opened.document.datasets)
        : opened.metadata.pictures && !issue
          ? 0
          : undefined
  // Several main pictures leave the choice open. The example still skips a thumbnail.
  const first =
    reports.datasets.find(({ index, role }) =>
      main === undefined ? dataset === undefined && role === 'main' && !issue : index === main,
    ) ??
    reports.datasets.find(({ operations }) => operations.includes('preview')) ??
    reports.datasets[0]
  const step: { next?: readonly string[]; message?: string } = first
    ? nextStep(
        first,
        reports.datasetCount,
        id,
        limits,
        reader,
        first.index === main,
        dataset !== undefined,
        opened.kind === 'native' ? opened.guide : undefined,
      )
    : {}
  if (opened.kind === 'native' && opened.pdf) {
    const { pageCount, pages } = opened.pdf.report
    const selected = options.page === undefined ? undefined : pages[options.page - 1]
    const scan = selected ?? pages.find((p) => p.scan && !p.unsupported)
    const hint = [
      `This PDF has ${pageCount} page${pageCount === 1 ? '' : 's'} and ${count} figure${count === 1 ? '' : 's'}.`,
    ]
    if (first) step.next = ['convert', 'INPUT', 'figure.png', '--dataset', String(first.index)]
    if (scan?.scan && !scan.unsupported) {
      hint.push(`For the scan on page ${scan.page}, use openImage({ file, page: ${scan.page} }).`)
      if (dataset === undefined)
        step.next = ['convert', 'INPUT', 'page.png', '--page', String(scan.page)]
    } else hint.push('Rendering a page needs a PDF program.')
    const broken = pages.filter((p) => p.unsupported === 'damaged' || p.unsupported === 'complex')
    if (broken[0])
      hint.push(
        `${broken.length === 1 ? `Page ${broken[0].page}` : `${broken.length} pages`} could not be read to the end. Figures can be missing.`,
      )
    if (first)
      hint.push(`For the first listed figure, use openImage({ file, dataset: ${first.index} }).`)
    const more = reports.nextDataset
    if (more !== undefined)
      hint.push(
        `The list stops at figure ${more - 1}. For the next ones, inspect again with dataset: ${more}.`,
      )
    step.message = hint.join(' ')
  }
  // Only the frames of such a file are pictures of their own, not steps of an animation.
  const pages =
    opened.kind === 'image' && opened.codec[sourceFacts]?.frameGeometry && opened.metadata.frames
  if (pages && pages > 1)
    step.message =
      `${step.message ?? ''} This file has ${pages} pages. For the second one use openImage({ file, frame: 1 }).`.trim()
  if (opened.kind === 'native' && opened.namedChannels?.rgb && !reader && dataset === undefined) {
    if (opened.namedChannels.display) {
      step.next = ['preview', 'INPUT', '--output', 'preview.png']
      step.message =
        'Use openImage(file) for RGB or openImage({ file, channel: "R" }) for red samples.'
    } else {
      step.next = ['preview', 'INPUT', '--channel', 'R', '--output', 'preview.png']
      step.message = 'Choose a channel. Use openImage({ file, channel: "R" }) for red samples.'
    }
  }
  const layer = reports.layers?.items.find(
    (item) => item.dataset !== undefined && (dataset === undefined || dataset === item.dataset),
  )
  const layerCall = layer
    ? `For the layer at index ${layer.index}, use openImage({ file, dataset: ${layer.dataset} }).`
    : undefined
  if (issue) return { ...step, message: layerCall ? `${issue} ${layerCall}` : issue }
  const notes = [
    ...(layerCall ? [layerCall] : []),
    ...(step.message ? [step.message] : []),
    ...(opened.kind === 'native' && opened.namedChannels ? [opened.namedChannels.summary] : []),
  ]
  return { ...step, ...(notes.length ? { message: notes.join(' ') } : {}) }
}
