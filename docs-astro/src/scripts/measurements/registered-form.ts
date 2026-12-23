import { examplePair, particle } from '../../../../examples/registered-measurements/sample.ts'
import type { Alignment } from '../../../../src/analysis/registered/request.ts'
import {
  boundaries,
  button,
  element,
  field,
  type LoadedRegion,
  label,
  loadRegion,
  menu,
  patchSettings,
  put,
  region,
  setPolygon,
  setRectangle,
  showShape,
  value,
} from './registered-controls.ts'
import type { Acquisition, Preview } from './registered-model.ts'
import { concise } from './registered-plots.ts'

const examples = new Map<string, Promise<File>>()
function example(name: string) {
  const file = examples.get(name)
  if (file) return file
  const response = fetch(`/measurements/v1/${name}`).then(async (response) => {
    if (!response.ok) throw new Error('Could not load the example.')
    return new File([await response.blob()], name)
  })
  examples.set(name, response)
  response.catch(() => examples.delete(name))
  return response
}

// Cache the two small built-in controls on this page only. Local file selection
// and export must never trigger a network read, even on first use.
export function loadExamples() {
  return Promise.allSettled([example('partial.bcf'), example('registered-tiles.tif')])
}

export async function sources(source: string) {
  if (source === 'local') return Array.from(field('files').files ?? [])
  if (source === 'partial') return [await example('partial.bcf')]
  const bytes = examplePair(source === 'B' || source === 'C' ? source : 'A')
  const spectrum = new File([bytes.spc], 'map.spc')
  if (source === 'aggregate') return [spectrum]
  const files = [
    new File([bytes.spd], 'map.spd'),
    new File([bytes.ipr], 'field.ipr'),
    source === 'tiles'
      ? await example('registered-tiles.tif')
      : new File([bytes.image], 'image.gsf'),
  ]
  if (source !== 'raw') files.push(spectrum)
  return files
}

function energy(data: Acquisition) {
  return data.inspection.detectors
    .find((d) => d.id === data.detector?.frame.datasetId)
    ?.axes.find((a) => a.id === 'energy')
}
export function resetWindows(data: Acquisition) {
  const axis = energy(data)
  const coords = axis?.coordinates
  const unit = menu('unit').value
  const second = axis && axis.length > 1 ? 1 : 0
  const at = (i: number) =>
    unit !== 'bin' && coords && 'origin' in coords ? coords.origin + coords.step * i : i
  for (const key of ['from', 'to']) {
    put(`A-${key}`, at(0))
    put(`B-${key}`, at(second))
  }
  label(
    'energy',
    axis?.unit
      ? `Both endpoints count. The map has ${axis.length} bins from ${concise(at(0))} to ${concise(at(axis.length - 1))} ${unit}. Windows can overlap.`
      : 'No energy calibration. Use zero-based bin indices only. Both endpoints count.',
  )
}
function area(rect?: { x: number; y: number; width: number; height: number }) {
  element('extent').hidden = !rect
  if (rect) {
    put('area-x', rect.x)
    put('area-y', rect.y)
    put('area-width', rect.width)
    put('area-height', rect.height)
  }
}
export function configure(data: Acquisition, source: string) {
  const { inspection, image, pair } = data
  const local = source === 'local',
    tiled = source === 'tiles'
  const select = menu('pair')
  select.replaceChildren(new Option('Choose a pair', ''))
  for (const choice of inspection.pairs)
    select.add(new Option(`${choice.imageDataset} → ${choice.detectorDataset}`, choice.pairId))
  select.value = pair?.pairId ?? ''
  element('pair-label').hidden = inspection.pairs.length < 2
  button('load').disabled = !pair
  const axis = energy(data)
  const unit = menu('unit')
  unit.replaceChildren(new Option('Bin', 'bin'))
  if (axis?.unit) {
    unit.add(new Option(axis.unit, axis.unit))
    unit.value = axis.unit
  }
  unit.disabled = !axis?.unit
  resetWindows(data)
  const spacing = menu('spacing-unit')
  spacing.replaceChildren(new Option('Pixel', 'pixel'))
  const u = image?.frame.axes[0].unit
  if (u && image.frame.axes[1].unit === u && u !== 'pixel') spacing.add(new Option(u, u))
  const channels = menu('channel')
  channels.replaceChildren()
  for (let i = 0; i < (image?.channels ?? 1); i++)
    channels.add(
      new Option(image?.channels === 3 ? ['Red', 'Green', 'Blue'][i] : String(i), String(i)),
    )
  const cropped = (p: Acquisition['image']) =>
    p && (p.width !== p.frame.width || p.height !== p.frame.height)
  area(cropped(image) ? image : undefined)
  button('focus').hidden = !pair || (!cropped(image) && !cropped(data.detector))
  field('patch-enabled').checked = !!pair && !local
  put('size', tiled ? 16 : local ? 64 : 6)
  put('overlap', tiled ? 4 : local ? 16 : 2)
  put('halo', tiled ? 2 : local ? 4 : 1)
  put('spacing', 1)
  put('patch', 1)
  put('cutoff', 128)
  menu('predict').value = 'threshold'
  menu('padding').value = 'edge'
  menu('show').value = 'grid'
  menu('model').value = 'affine'
  field('reflect').checked = !local
  put('test-point', 1)
  put('tolerance', 1.5)
  put('bin', 0)
  menu('shape').value = 'rectangle'
  let loadedRegion: LoadedRegion | undefined
  if (tiled) setRectangle(10, 10, 20, 20)
  else if (local)
    setRectangle(0, 0, Math.min(32, image?.width ?? 1), Math.min(32, image?.height ?? 1))
  else if (source === 'A' || source === 'B' || source === 'raw')
    loadedRegion = loadRegion(data, particle)
  else setRectangle(2, 2, 4, 4)
  setPolygon(boundaries())
  showShape()
  label(
    'details',
    [
      `${inspection.kind.toUpperCase()} · ${inspection.resources.map((r) => r.id).join(', ')}`,
      ...(pair
        ? [`Image ${pair.imageDataset} → detector ${pair.detectorDataset}. Pair ID ${pair.pairId}.`]
        : []),
      ...[...inspection.images, ...inspection.detectors].map(
        (d) =>
          `${d.id + (d.valid ? '' : ' (invalid)')} · ${d.sampleType} · ${d.axes.map((a) => `${a.id} × ${a.length}${'origin' in a.coordinates ? ` (first center ${a.coordinates.origin}, step ${a.coordinates.step} ${a.unit ?? 'uncalibrated'})` : ''}`).join(', ')}`,
      ),
      ...(inspection.skippedMap ? ['The reader skipped an incomplete spatial map.'] : []),
    ].join('\n'),
  )
  return loadedRegion
}
type Request = Preview['job']['request']

// The form represents two windows with one unit and a square input. Never silently
// round a loaded job to these controls or change its predictor, region or padding.
export function restore(data: Acquisition, request: Request) {
  const {
    patches: p,
    recipe: { windows, roi },
  } = request
  const [a, b] = windows
  if (!data.pair || data.pair.pairId !== request.alignment.pairId)
    throw new Error('Select the matching image and detector first.')
  if (
    !a ||
    !b ||
    windows.length !== 2 ||
    a.unit !== b.unit ||
    !Array.from(menu('unit').options).some((o) => o.value === a.unit)
  )
    throw new Error(
      'This editor needs two windows with the same units. Use the verifier for other jobs.',
    )
  if (p) {
    if (
      p.size[0] !== p.size[1] ||
      p.spacing.x !== p.spacing.y ||
      p.overlap?.[0] !== p.overlap?.[1] ||
      p.scale ||
      p.layout !== 'HWC' ||
      p.sampling !== (p.spacing.unit === 'pixel' && p.spacing.x === 1 ? 'nearest' : 'bilinear') ||
      (p.padding.mode === 'constant' && p.padding.value !== 0) ||
      !Array.from(menu('spacing-unit').options).some((o) => o.value === p.spacing.unit) ||
      p.channel >= menu('channel').length
    )
      throw new Error(
        'Use the verifier for this patch configuration. The editor accepts square inputs at uniform spacing.',
      )
  }
  const loadedRegion = loadRegion(data, roi)
  menu('unit').value = a.unit
  resetWindows(data)
  for (const [key, w] of [
    ['A', a],
    ['B', b],
  ] as const) {
    put(`${key}-from`, w.from)
    put(`${key}-to`, w.to)
  }
  field('patch-enabled').checked = !!p
  if (p) {
    area(p.extent)
    put('size', p.size[0])
    put('overlap', p.overlap?.[0] ?? 0)
    put('halo', p.halo ?? 0)
    put('spacing', p.spacing.x)
    menu('spacing-unit').value = p.spacing.unit
    menu('channel').value = String(p.channel)
    menu('predict').value =
      p.threshold !== undefined ? 'threshold' : p.policy === 'core' ? 'core' : 'identity'
    put('cutoff', p.threshold ?? 128)
    menu('padding').value = p.padding.mode
  }
  return { loadedRegion, names: [a.name, b.name] }
}

export function requestFor(
  data: Acquisition,
  alignment: Alignment,
  names: readonly string[],
  loadedRegion?: LoadedRegion,
) {
  const pair = data.pair
  if (!pair) throw new Error(data.inspection.requires)
  const unit = menu('unit').value
  return {
    schemaVersion: 1,
    operation: 'registered-spectrum',
    imageDataset: pair.imageDataset,
    detectorDataset: pair.detectorDataset,
    alignment,
    recipe: {
      roi: region(data.image, loadedRegion),
      windows: ['A', 'B'].map((key, i) => ({
        name: names[i],
        unit,
        from: value(`${key}-from`),
        to: value(`${key}-to`),
      })),
    },
    ...(field('patch-enabled').checked ? { patches: patchSettings() } : {}),
  }
}
