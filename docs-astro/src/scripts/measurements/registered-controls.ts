import { controlFit } from '../../../../examples/registered-measurements/sample.ts'
import type { Landmark } from '../../../../src/analysis/registered/fit.ts'
import {
  imageBoundary,
  inverseAffine,
  mapPoint,
  physicalAxes,
} from '../../../../src/analysis/registered/frame.ts'
import type { Alignment, PatchExample } from '../../../../src/analysis/registered/request.ts'
import type { Acquisition, Point, Preview } from './registered-model.ts'
import { concise } from './registered-plots.ts'

export function element(id: string) {
  const e = document.getElementById(`rm-${id}`)
  if (!e) throw new Error(`Missing control ${id}`)
  return e
}
export const label = (id: string, text: string) => {
  element(id).textContent = text
}
export function field(id: string) {
  const e = element(id)
  if (!(e instanceof HTMLInputElement)) throw new Error('Expected input')
  return e
}
export function menu(id: string) {
  const e = element(id)
  if (!(e instanceof HTMLSelectElement)) throw new Error('Expected selector')
  return e
}
export function button(id: string) {
  const e = element(id)
  if (!(e instanceof HTMLButtonElement)) throw new Error('Expected button')
  return e
}
export function canvas(id: string) {
  const e = element(id)
  if (!(e instanceof HTMLCanvasElement)) throw new Error('Expected plot')
  return e
}
function vertices() {
  const e = element('vertices')
  if (!(e instanceof HTMLTextAreaElement)) throw new Error('Expected points')
  return e
}
export const value = (id: string) => field(id).valueAsNumber
export const put = (id: string, n: number) => {
  field(id).value = String(n)
}
export function setRectangle(x: number, y: number, w: number, h: number) {
  put('x', x)
  put('y', y)
  put('width', w)
  put('height', h)
}
export function setPolygon(points: readonly Point[]) {
  vertices().value = points.map((p) => `${p.x}, ${p.y}`).join('\n')
}
export function boundaries(): Point[] {
  if (menu('shape').value === 'polygon') {
    const text = vertices().value.trim()
    if (!text) return []
    return text.split(/\r?\n/u).map((line) => {
      const pair = line.trim().split(/\s*,\s*|\s+/u)
      if (pair.length !== 2 || pair.some((k) => !k || !Number.isFinite(Number(k))))
        throw new Error('Enter one x,y pair per line.')
      return { x: Number(pair[0]), y: Number(pair[1]) }
    })
  }
  const x = value('x'),
    y = value('y'),
    u = x + value('width'),
    v = y + value('height')
  return [
    { x, y },
    { x: u, y },
    { x: u, y: v },
    { x, y: v },
  ]
}
export function showShape() {
  const polygon = menu('shape').value === 'polygon'
  element('polygon').hidden = !polygon
  element('rectangle').hidden = polygon
}
export type LoadedRegion = ReturnType<typeof loadRegion>

export function region(plane: Acquisition['image'], loaded?: LoadedRegion) {
  const physical = loaded?.roi.coordinateSpace === 'physical'
  if (!plane) throw new Error('Choose an image.')
  const points = boundaries()
  // Rounding a physical edge through image coordinates can lose a detector center.
  const shape = menu('shape').value
  const prior = loaded?.roi.geometry.kind === shape ? loaded : undefined
  if (
    prior &&
    prior.points.length === points.length &&
    points.every((p, i) => p.x === prior.points[i]?.x && p.y === prior.points[i]?.y)
  )
    return prior.roi
  const common = loaded?.roi ?? {
    schemaVersion: 1,
    id: 'particle',
    axisIds: ['x', 'y'],
    fixedIndices: [],
  }
  const space = physical
    ? { coordinateSpace: 'physical', units: plane.frame.axes.map((a) => a.unit) }
    : { coordinateSpace: 'pixel' }
  const coords = physical ? physicalAxes(plane.frame) : undefined
  const mapped = coords
    ? points.map((p) => {
        const next = mapPoint(coords, p)
        return { x: prior?.x.get(p.x) ?? next.x, y: prior?.y.get(p.y) ?? next.y }
      })
    : points
  if (shape === 'polygon')
    return { ...common, ...space, geometry: { kind: 'polygon', points: mapped } }
  const a = mapped[0],
    b = mapped[2]
  if (!a || !b || !(value('width') > 0 && value('height') > 0))
    throw new Error('Both rectangle dimensions must be positive.')
  return {
    ...common,
    ...space,
    geometry: {
      kind: 'rectangle',
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width:
        prior?.roi.geometry.kind === 'rectangle' && value('width') === prior.width
          ? prior.roi.geometry.width
          : Math.abs(b.x - a.x),
      height:
        prior?.roi.geometry.kind === 'rectangle' && value('height') === prior.height
          ? prior.roi.geometry.height
          : Math.abs(b.y - a.y),
    },
  }
}

export function loadRegion(data: Acquisition, roi: Preview['job']['request']['recipe']['roi']) {
  if (!data.image) throw new Error('Select an image to edit this region.')
  const m =
    roi.coordinateSpace === 'physical' ? inverseAffine(physicalAxes(data.image.frame)) : undefined
  const toPixel = (p: Point) => (m ? imageBoundary(m, p) : p)
  const g = roi.geometry
  menu('shape').value = g.kind
  // Keep each displayed coordinate tied to its original value, including
  // descending axes and vertices that change position in the list.
  const x = new Map<number, number>(),
    y = new Map<number, number>()
  if (g.kind === 'rectangle') {
    const a = toPixel(g),
      b = toPixel({ x: g.x + g.width, y: g.y + g.height })
    setRectangle(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y))
    const right = value('x') + value('width')
    const bottom = value('y') + value('height')
    x.set(a.x < b.x ? value('x') : right, g.x)
    x.set(a.x < b.x ? right : value('x'), g.x + g.width)
    y.set(a.y < b.y ? value('y') : bottom, g.y)
    y.set(a.y < b.y ? bottom : value('y'), g.y + g.height)
  } else if (g.kind === 'polygon') {
    setPolygon(
      g.points.map((p) => {
        const pixel = toPixel(p)
        x.set(pixel.x, p.x)
        y.set(pixel.y, p.y)
        return pixel
      }),
    )
  }
  showShape()
  return { roi, points: boundaries(), x, y, width: value('width'), height: value('height') }
}

export function generatedPairs(source: string) {
  if (!['A', 'B', 'raw', 'tiles'].includes(source)) return []
  const scale = source === 'tiles' ? 5 : 1
  return controlFit.pairs.map((p, i): Landmark => {
    const x = source === 'B' && p.from.x === 10 ? 8 : p.from.x
    return {
      from: { x: x * scale, y: p.from.y * scale },
      to: { x: source === 'B' ? 4.5 - x / 2 : p.to.x, y: p.to.y },
      role: i === 4 ? 'checkpoint' : 'fit',
    }
  })
}

export function editLandmarks(pairs: Landmark[], change: () => void) {
  const list = element('points')
  list.replaceChildren()
  for (const [i, pair] of pairs.entries()) {
    const group = document.createElement('div'),
      row = document.createElement('div'),
      grid = document.createElement('div')
    group.className = 'rm-point'
    row.className = 'rm-row'
    grid.className = 'rm-fields'
    const title = document.createElement('strong')
    title.textContent = `Pair ${i + 1}`
    const role = document.createElement('select')
    role.setAttribute('aria-label', `Role of pair ${i + 1}`)
    role.add(new Option('Fit', 'fit'))
    role.add(new Option('Checkpoint', 'checkpoint'))
    role.add(new Option('Disabled', 'disabled'))
    role.value = pair.role ?? 'fit'
    role.onchange = () => {
      const current = pairs[i]
      if (current)
        pairs[i] = {
          ...current,
          role:
            role.value === 'checkpoint'
              ? 'checkpoint'
              : role.value === 'disabled'
                ? 'disabled'
                : 'fit',
        }
      change()
    }
    const residual = document.createElement('span')
    residual.id = `rm-residual-${i}`
    row.append(title, role, residual)
    for (const side of ['from', 'to'] as const)
      for (const axis of ['x', 'y'] as const) {
        const caption = document.createElement('label'),
          input = document.createElement('input')
        const name = (side === 'from' ? 'Img ' : 'Map ') + axis
        caption.textContent = name
        input.setAttribute('aria-label', `Pair ${i + 1} ${name}`)
        input.type = 'number'
        input.step = 'any'
        input.value = String(pair[side][axis])
        input.oninput = () => {
          const current = pairs[i]
          if (current)
            pairs[i] = { ...current, [side]: { ...current[side], [axis]: input.valueAsNumber } }
          change()
        }
        caption.append(input)
        grid.append(caption)
      }
    group.append(row, grid)
    list.append(group)
  }
}

export function showFit(result: Preview, supplied?: Alignment) {
  const { alignment } = result.job
  const f = alignment.diagnostics
  const summary = (n: number | null) => (n === null ? 'none' : concise(n))
  if (f) {
    label(
      'evidence',
      `${f.model} · ${f.reflected ? 'reflected' : 'no reflection'} · ${f.training.count} fit pairs\nRMS ${summary(f.training.rms)} px · max ${summary(f.training.maximum)} px\n${f.checkpoints.count} held out · RMS ${summary(f.checkpoints.rms)} px · max ${summary(f.checkpoints.maximum)} px${f.minimal ? '\nMinimal fit. No redundant pairs.' : ''}`,
    )
    for (const point of [...f.training.errors, ...f.checkpoints.errors])
      label(`residual-${point.index}`, `${concise(point.distance)} px`)
  } else if (supplied?.kind === 'supplied')
    label('evidence', `Supplied matrix · ${supplied.reference}`)
  label(
    'matrix',
    `Forward [${alignment.forward.join(', ')}]\nInverse [${alignment.inverse.join(', ')}]\n${f ? `Condition ${concise(f.condition)} · ` : ''}Physical alignment unverified.`,
  )
}

export function patchSettings(): PatchExample {
  const size = value('size'),
    overlap = value('overlap'),
    spacing = value('spacing')
  const classify = menu('predict').value === 'threshold'
  return {
    size: [size, size],
    overlap: [overlap, overlap],
    halo: value('halo'),
    channel: Number(menu('channel').value),
    spacing: { x: spacing, y: spacing, unit: menu('spacing-unit').value },
    layout: 'HWC',
    sampling: spacing === 1 && menu('spacing-unit').value === 'pixel' ? 'nearest' : 'bilinear',
    padding: menu('padding').value === 'edge' ? { mode: 'edge' } : { mode: 'constant', value: 0 },
    policy: menu('predict').value === 'identity' ? 'mean' : 'core',
    ...(classify ? { threshold: value('cutoff') } : {}),
    ...(element('extent').hidden
      ? {}
      : {
          extent: {
            x: value('area-x'),
            y: value('area-y'),
            width: value('area-width'),
            height: value('area-height'),
          },
        }),
  }
}
