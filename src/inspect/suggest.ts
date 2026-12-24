import { sourceFacts } from '../codec.ts'
import { rasterSampleBytes } from '../sample-bytes.ts'
import { mainDatasetIndex } from '../scientific/names.ts'
import { planeIndices, previewLevel } from './describe.ts'
import type { Opened, ReaderGuide } from './discover.ts'
import { displayPlane } from './limits.ts'
import { hiddenTextHint, pdfCounts, pdfHint } from './pdf-hint.ts'
import { discoveryBytes } from './source.ts'
import type { InspectedDataset, Inspection, InspectionOptions } from './types.ts'

function nextStep(
  dataset: InspectedDataset,
  count: number,
  reader: string,
  limits: Inspection['limits'],
  explicitReader?: string,
  isDefault = false,
  explicitDataset = false,
  guide?: ReaderGuide,
): Pick<Inspection, 'next' | 'message'> {
  if (dataset.operations.includes('preview')) {
    const maxBytes = limits.maxWorkingBytes
    const args = explicitReader ? ['--reader', explicitReader] : []
    if (count > 1 || explicitDataset) args.push('--dataset', String(dataset.index))
    const choices = dataset.axes.filter(
      (axis) => axis.length > 1 && !dataset.plane?.includes(axis.id),
    )
    for (const axis of choices) args.push('--at', `${axis.id}=0`)
    const { width, height, sampleType, components } = dataset
    if (width && height && sampleType && components) {
      const bytes = components.length * rasterSampleBytes(sampleType)
      const [x, y] = planeIndices(dataset)
      const level = previewLevel(dataset, 512)
      const size = displayPlane(
        { width: level?.lengths[x] ?? width, height: level?.lengths[y] ?? height },
        { width: 512, height: 512 },
        bytes,
        !!dataset.regionReads,
        maxBytes,
      )
      // These uncompressed readers must fetch at least the selected rows outside
      // the shared header. Decoded size is not a read estimate for compressed tiles.
      if (size && guide?.uncompressedRows) {
        if (width * size.height * bytes - discoveryBytes > limits.maxExecutionBytes)
          return {
            message:
              'The preview exceeds maxExecutionBytes. Choose a smaller "region" or raise the read budget.',
          }
        if (
          size.sampled &&
          width * bytes > discoveryBytes &&
          size.height > limits.maxExecutionReads
        )
          return {
            message:
              'The sampled rows exceed maxExecutionReads. Choose a smaller "height" or raise the read budget.',
          }
      }
      if (!size) {
        if (!dataset.regionReads)
          return {
            message:
              'The reader needs the full plane. Use a smaller source or increase maxWorkingBytes.',
          }
        const edge = Math.min(512, Math.floor(Math.sqrt(maxBytes / (Math.max(4, bytes) + 4))))
        if (!edge)
          return { message: 'Increase maxWorkingBytes to hold at least one display sample.' }
        const w = Math.min(edge, width)
        const h = Math.min(edge, height)
        const region = [Math.floor((width - w) / 2), Math.floor((height - h) / 2), w, h].join(',')
        return {
          next: ['preview', 'INPUT', ...args, '--region', region, '--output', 'preview.png'],
          message:
            'The full plane exceeds the preview budget. The example selects a central region in source pixels.',
        }
      }
    }
    return {
      next: ['preview', 'INPUT', ...args, '--output', 'preview.png'],
      ...(choices.length || count > 1
        ? {
            message:
              count > 1 && isDefault
                ? `This file has ${count} datasets. "dataset" ${dataset.index} is the main picture and the default.${choices.length ? ' The example uses index 0 on each extra axis.' : ''}`
                : `This file has ${count} dataset${count === 1 ? '' : 's'}. The example uses "dataset" ${dataset.index} and index 0 on each extra axis.`,
          }
        : {}),
    }
  }
  if (guide?.verboseAxes) {
    return { next: ['inspect', '--reader', reader.slice(12), '--input', 'INPUT', '--verbose'] }
  }
  return {
    message:
      'Inspect the axes before choosing a native selection. There is no default image plane.',
  }
}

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
    const hint = [pdfCounts(pageCount, count)]
    if (first) step.next = ['convert', 'INPUT', 'figure.png', '--dataset', String(first.index)]
    if (scan?.scan && !scan.unsupported) {
      hint.push(`For the scan on page ${scan.page}, use openImage({ file, page: ${scan.page} }).`)
      if (dataset === undefined)
        step.next = ['convert', 'INPUT', 'page.png', '--page', String(scan.page)]
    }
    const whole = selected ?? pages.find((p) => !p.scan)
    if (whole && !whole.scan) hint.push(pdfHint(whole.page, options.name))
    const hidden = selected ?? pages.find((p) => p.hiddenText)
    if (hidden?.hiddenText) hint.push(hiddenTextHint(hidden.page, options.name))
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
    ? `For layer ${layer.index}${layer.name ? ` ${JSON.stringify(layer.name)}` : ''}, use openImage({ file, dataset: ${layer.dataset} }).`
    : undefined
  if (issue) return { ...step, message: layerCall ? `${issue} ${layerCall}` : issue }
  const notes = [
    ...(layerCall ? [layerCall] : []),
    ...(step.message ? [step.message] : []),
    ...(opened.kind === 'native' && opened.namedChannels ? [opened.namedChannels.summary] : []),
  ]
  return { ...step, ...(notes.length ? { message: notes.join(' ') } : {}) }
}
