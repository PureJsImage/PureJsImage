// The page loads the viewer. Then a few lines show a view:
//
//   <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css">
//   <script src="https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js"></script>
//
//   const view = await openView(worker, { input: file })
//   const map = L.map(element, { crs: L.CRS.Simple, minZoom: 1 - view.levels.length })
//   map.fitBounds([[-view.height, 0], [0, view.width]])
//   leafletLayer(L, view).addTo(map)
import type { WorkerView } from './client.ts'

interface Coordinates {
  readonly x: number
  readonly y: number
  readonly z: number
}
type Done = (error: unknown, tile: HTMLElement) => void
interface GridLayer {
  createTile: (at: Coordinates, done: Done) => HTMLElement
  on(name: 'tileunload', listener: (event: { readonly tile: HTMLElement }) => void): unknown
}
/** The parts of Leaflet that are used. Pass its `L`. */
export interface Leaflet<Layer extends GridLayer> {
  gridLayer(options: object): Layer
}

/** A layer for a Leaflet map with `crs: L.CRS.Simple`. Zoom 0 is full size, and -1 is half. */
export function leafletLayer<Layer extends GridLayer>(leaflet: Leaflet<Layer>, view: WorkerView) {
  const { width, height, tileSize, levels, tile } = view
  const minZoom = 1 - levels.length
  const range = { minZoom, minNativeZoom: minZoom, maxNativeZoom: 0, maxZoom: 4 }
  const bounds = [
    [-height, 0],
    [0, width],
  ]
  const layer = leaflet.gridLayer({ tileSize, ...range, bounds, noWrap: true })
  const stops = new WeakMap<HTMLElement, AbortController>()
  layer.createTile = ({ x, y, z }, done) => {
    const canvas = document.createElement('canvas')
    const stop = new AbortController()
    stops.set(canvas, stop)
    tile({ level: -z, x, y, signal: stop.signal }).then(
      ({ bitmap, width, height }) => {
        Object.assign(canvas, { width, height })
        Object.assign(canvas.style, { width: `${width}px`, height: `${height}px` })
        canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
        done(null, canvas)
      },
      (error: unknown) => done(error, canvas),
    )
    return canvas
  }
  layer.on('tileunload', ({ tile }) => stops.get(tile)?.abort())
  return layer
}
