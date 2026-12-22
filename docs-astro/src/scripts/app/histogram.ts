// The values that a step read, with the part that it keeps in color.
import { shown, type Unit } from './numbers.ts'
import type { Values } from './program.ts'
import type { Bars } from './protocol.ts'

const [wide, high] = [256, 64]
const space = 'http://www.w3.org/2000/svg'

/** The two words that descriptions use for a limit on the samples. */
export const limits = ['above', 'below'] as const
export type Limit = (typeof limits)[number]

const numberOf = (values: Values, key: Limit) => {
  const value = values[key]
  return typeof value === 'number' ? value : undefined
}

/** Tell which bars are kept. A bar is one piece, so its middle decides. */
export function keptBars({ low, step, counts }: Bars, used: Values): readonly boolean[] {
  const [above, below] = limits.map((key) => numberOf(used, key))
  return counts.map((_, i) => {
    const middle = low + (i + 0.5) * step
    return (above === undefined || middle > above) && (below === undefined || middle < below)
  })
}

/** A bar holds its upper edge and not its lower one, so zeros stand in a bar that starts below. */
export const leastOf = ({ low, step }: Bars) => (low < 0 && low + step >= 0 ? 0 : low)

const bars = (counts: readonly number[], chosen: (i: number) => boolean, most: number) =>
  counts
    .flatMap((count, i) => {
      if (!count || !chosen(i)) return []
      const side = wide / counts.length
      // The square root keeps small groups of values visible.
      const tall = Math.max(1, high * Math.sqrt(count / most))
      return [
        `M${(i * side).toFixed(2)} ${high}v${(-tall).toFixed(2)}h${side.toFixed(2)}v${tall.toFixed(2)}z`,
      ]
    })
    .join('')

export interface HistogramView {
  readonly element: HTMLElement
  update(histogram: Bars, used: Values): void
}

/** `move` gets a new limit while the person drags one. */
export function createHistogram(
  unit: Unit,
  move: (limit: Limit, value: number, moving: boolean) => void,
): HistogramView {
  const element = document.createElement('figure')
  element.className = 'histogram'
  const svg = document.createElementNS(space, 'svg')
  svg.setAttribute('viewBox', `0 0 ${wide} ${high}`)
  svg.setAttribute('preserveAspectRatio', 'none')
  svg.setAttribute('role', 'img')
  const make = (name: string) => {
    const path = document.createElementNS(space, 'path')
    path.setAttribute('class', name)
    svg.append(path)
    return path
  }
  const [rest, kept, lines] = [make('rest'), make('kept'), make('limit')]
  const caption = document.createElement('figcaption')
  const [from, to] = [document.createElement('span'), document.createElement('span')]
  caption.append(from, to)
  element.append(svg, caption)

  let bounds = { low: 0, high: 1 }
  let now: Values = {}
  let held: Limit | undefined
  const valueAt = (event: PointerEvent) => {
    const { left, width } = svg.getBoundingClientRect()
    const share = Math.min(1, Math.max(0, (event.clientX - left) / width))
    return Number((bounds.low + share * (bounds.high - bounds.low)).toPrecision(4))
  }
  svg.addEventListener('pointerdown', (event) => {
    const at = valueAt(event)
    const far = (key: Limit) => Math.abs((numberOf(now, key) ?? Number.POSITIVE_INFINITY) - at)
    const own = limits.filter((key) => numberOf(now, key) !== undefined)
    held = own.sort((a, b) => far(a) - far(b))[0]
    if (!held) return
    svg.setPointerCapture(event.pointerId)
    move(held, at, true)
  })
  svg.addEventListener('pointermove', (event) => {
    if (held) move(held, valueAt(event), true)
  })
  const drop = (event: PointerEvent) => {
    if (held) move(held, valueAt(event), false)
    held = undefined
  }
  svg.addEventListener('pointerup', drop)
  svg.addEventListener('pointercancel', () => {
    held = undefined
  })

  return {
    element,
    update(histogram, used) {
      const { low, step, counts } = histogram
      now = used
      bounds = { low, high: low + step * counts.length }
      const most = Math.max(1, ...counts)
      const chosen = keptBars(histogram, used)
      rest.setAttribute(
        'd',
        bars(counts, (i) => !chosen[i], most),
      )
      kept.setAttribute(
        'd',
        bars(counts, (i) => chosen[i] ?? false, most),
      )
      const place = (value: number) => (wide * (value - low)) / (bounds.high - low)
      const own = limits.flatMap((key) => numberOf(used, key) ?? [])
      lines.setAttribute(
        'd',
        own
          .map((value) => `M${Math.min(wide, Math.max(0, place(value))).toFixed(2)} 0V${high}`)
          .join(''),
      )
      svg.classList.toggle('movable', own.length > 0)
      const total = counts.reduce((sum, count) => sum + count, 0)
      const inside = counts.reduce((sum, count, i) => sum + (chosen[i] ? count : 0), 0)
      const least = leastOf(histogram)
      svg.setAttribute(
        'aria-label',
        `Values from ${shown(least, unit)} to ${shown(bounds.high, unit)}. ${((100 * inside) / Math.max(1, total)).toFixed(1)}% are kept.`,
      )
      from.textContent = shown(least, unit)
      to.textContent = shown(bounds.high, unit)
    },
  }
}
