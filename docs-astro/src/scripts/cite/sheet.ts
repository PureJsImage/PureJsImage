// The whole page or picture, with the parts of a citation drawn on it.
import type { CitedRole } from '../../../../src/cite/types.ts'
import { byId } from '../app/dom.ts'
import type { Area } from '../app/protocol.ts'
import { draw as dragging, mark } from '../pictures/controls.ts'

export interface Drawn {
  readonly bitmap: ImageBitmap
  readonly width: number
  readonly height: number
  /** A larger drawing would show no more. */
  readonly final?: boolean
}
/** A part in shares of the page, from 0 to 1. */
export type Part = Area & { readonly role: CitedRole }

export interface SheetOptions {
  /** Draw the page at about this width. Nothing when it was stopped. */
  readonly draw: (width: number) => Promise<Drawn | undefined>
  readonly choose: (index: number) => void
  readonly drag: (part: Area) => void
}

const zooms = [1, 1.5, 2, 3, 4, 6] as const
/** Letters are easy to read at this zoom. A person can go further. */
const mostOwnZoom = 3
/** About 40 MB of pixels on the page. A larger zoom shows the same pixels larger. */
const mostPixels = 10_000_000
/** A shorter drag is a click. */
const leastDrag = 0.002

export function createSheet({ draw, choose, drag }: SheetOptions) {
  const stage = byId('stage', HTMLElement)
  const sheet = byId('sheet', HTMLElement)
  const canvas = byId('canvas', HTMLCanvasElement)
  const smaller = byId('smaller', HTMLButtonElement)
  const larger = byId('larger', HTMLButtonElement)
  const picking = byId('pick', HTMLButtonElement)
  let size = { width: 1, height: 1 }
  let zoom = 0
  let parts: readonly Part[] = []
  let marks: HTMLElement[] = []
  let drawnWidth = 0

  const factor = () => zooms[zoom] ?? 1

  function layOut() {
    const times = factor()
    smaller.disabled = zoom === 0
    larger.disabled = zoom === zooms.length - 1
    byId('zoom', HTMLElement).textContent = times === 1 ? 'Fit' : `${times}×`
    stage.classList.toggle('zoomed', times > 1)
    stage.tabIndex = times > 1 ? 0 : -1
    sheet.style.width = `${100 * times}%`
    sheet.style.aspectRatio = `${size.width} / ${size.height}`
  }

  /** Draw again when the pixels on the page are too few for this zoom. False when it was stopped. */
  async function redraw(always = false) {
    const tall = size.height / size.width
    const wanted = Math.min(
      sheet.clientWidth * Math.min(2, devicePixelRatio),
      Math.sqrt(mostPixels / tall),
    )
    const width = Math.max(1, Math.floor(wanted))
    if (!always && width <= drawnWidth * 1.05) return true
    const drawn = await draw(width)
    if (!drawn) return false
    canvas.width = drawn.width
    canvas.height = drawn.height
    canvas.getContext('2d')?.drawImage(drawn.bitmap, 0, 0)
    drawn.bitmap.close()
    drawnWidth = drawn.final ? Number.POSITIVE_INFINITY : drawn.width
    sheet.classList.remove('stale')
    return true
  }

  function showParts(list: readonly Part[]) {
    for (const old of marks) old.remove()
    parts = list
    marks = list.map((part, i) => {
      const made = mark(sheet, part, `part ${part.role}`)
      made.onclick = () => choose(i)
      return made
    })
    // A small part lies on top of the row that holds it.
    const bySize = [...list.keys()].sort((a, b) => areaOf(list[b]) - areaOf(list[a]))
    for (const [order, i] of bySize.entries())
      marks[i]?.style.setProperty('z-index', `${order + 1}`)
  }

  /** The smallest part under a point. */
  function under(x: number, y: number) {
    let best = -1
    for (const [i, part] of parts.entries())
      if (
        x >= part.x &&
        x <= part.x + part.width &&
        y >= part.y &&
        y <= part.y + part.height &&
        (best < 0 || areaOf(part) < areaOf(parts[best]))
      )
        best = i
    return best
  }

  function pick(on: boolean) {
    picking.setAttribute('aria-pressed', String(on))
    byId('pick-help', HTMLElement).hidden = !on
    sheet.classList.toggle('draw', on)
    if (!on) {
      sheet.onpointerdown = null
      return
    }
    dragging(sheet, (from, to, click) => {
      const x = Math.min(from.x, to.x)
      const y = Math.min(from.y, to.y)
      const part = { x, y, width: Math.abs(from.x - to.x), height: Math.abs(from.y - to.y) }
      if (!click && part.width > leastDrag && part.height > leastDrag) return drag(part)
      const index = under(from.x, from.y)
      if (index >= 0) choose(index)
    })
  }

  function setZoom(wanted: number) {
    // Keep the middle of the view where it is.
    const middle = {
      x: (stage.scrollLeft + stage.clientWidth / 2) / stage.scrollWidth,
      y: (stage.scrollTop + stage.clientHeight / 2) / stage.scrollHeight,
    }
    zoom = Math.max(0, Math.min(zooms.length - 1, wanted))
    layOut()
    stage.scrollTo(
      middle.x * stage.scrollWidth - stage.clientWidth / 2,
      middle.y * stage.scrollHeight - stage.clientHeight / 2,
    )
    void redraw()
  }
  smaller.onclick = () => setZoom(zoom - 1)
  larger.onclick = () => setZoom(zoom + 1)
  picking.onclick = () => pick(picking.getAttribute('aria-pressed') !== 'true')

  return {
    pick,
    parts: showParts,
    /**
     * Show another page. The old one goes at once, so that no mark stands on the wrong page.
     * Gives false when the drawing was stopped.
     */
    async show(next: { readonly width: number; readonly height: number }, label: string) {
      size = next
      zoom = 0
      drawnWidth = 0
      showParts([])
      canvas.width = 1
      canvas.height = 1
      canvas.setAttribute('aria-label', label)
      sheet.classList.add('stale')
      stage.scrollTo(0, 0)
      layOut()
      return redraw(true)
    },
    /** Mark one part and bring it close. */
    focus(index: number, near = true) {
      for (const [i, item] of marks.entries()) item.classList.toggle('now', i === index)
      const part = parts[index]
      if (!part || !near) return
      const fit = Math.min(0.85 / part.width, mostOwnZoom)
      const level = zooms.findLastIndex((times) => times <= fit)
      zoom = Math.max(0, level)
      layOut()
      stage.scrollIntoView({ block: 'nearest', behavior: 'instant' })
      stage.scrollTo({
        left: (part.x + part.width / 2) * sheet.offsetWidth - stage.clientWidth / 2,
        top: (part.y + part.height / 2) * sheet.offsetHeight - stage.clientHeight / 2,
        behavior: 'instant',
      })
      if (zoom === 0) marks[index]?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
      void redraw()
    },
    fit() {
      zoom = 0
      layOut()
    },
  }
}

const areaOf = (part: Area | undefined) => (part ? part.width * part.height : 0)
