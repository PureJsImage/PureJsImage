// The page loads the viewer. Then a few lines show a view:
//
//   <script src="https://cdn.jsdelivr.net/npm/deck.gl@9.3.3/dist.min.js"></script>
//
//   const { Deck, OrthographicView, TileLayer, BitmapLayer } = deck
//   const view = await openView(worker, { input: file })
//   const target = [view.width / 2, view.height / 2]
//   new Deck({
//     parent: element,
//     views: new OrthographicView(),
//     controller: true,
//     initialViewState: { target, zoom: 1 - view.levels.length },
//     layers: [new TileLayer({ id: 'image', ...deckTiles(view, BitmapLayer) })],
//   })
import type { WorkerView } from './client.ts'
import type { BitmapTile } from './worker.ts'

interface TileIndex {
  readonly index: { readonly x: number; readonly y: number; readonly z: number }
}
export interface SubLayer {
  readonly id: string
  readonly data: BitmapTile | null
  readonly tile: TileIndex
}

/** Properties for a deck.gl TileLayer in an OrthographicView. Zoom 0 is full size. */
export function deckTiles<Layer>(
  { width, height, tileSize, levels, tile }: WorkerView,
  BitmapLayer: new (...props: object[]) => Layer,
) {
  return {
    ...{ tileSize, minZoom: 1 - levels.length, maxZoom: 0, extent: [0, 0, width, height] },
    async getTileData({ index: { x, y, z }, signal }: TileIndex & { signal?: AbortSignal }) {
      const { columns = 0, rows = 0 } = levels[-z] ?? {}
      if (x < 0 || y < 0 || x >= columns || y >= rows) return null
      return tile({ level: -z, x, y, ...(signal ? { signal } : {}) })
    },
    renderSubLayers({ data, tile: { index }, ...props }: SubLayer) {
      if (!data) return null
      const scale = 2 ** -index.z
      const [left, top] = [index.x * tileSize * scale, index.y * tileSize * scale]
      const bounds = [left, top + data.height * scale, left + data.width * scale, top]
      return new BitmapLayer(props, { data: null, image: data.bitmap, bounds })
    },
  }
}
