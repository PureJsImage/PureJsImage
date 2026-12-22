// The page loads the viewer. Then two lines show a view:
//
//   <script src="https://cdn.jsdelivr.net/npm/openseadragon@6.1.0/build/openseadragon/openseadragon.min.js"></script>
//
//   const view = await openView(worker, { input: file })
//   OpenSeadragon({ element, tileSources: openSeadragonSource(view) })
import type { WorkerView } from './client.ts'

/** The parts of an OpenSeadragon download that are used. */
export interface TileJob {
  readonly src: string
  readonly userData: { stop?: AbortController }
  finish(data: ImageBitmap, request: null, type: 'imageBitmap'): void
  fail(message: string, request: null): void
}

/** A tile source for OpenSeadragon 6, which counts levels from the smallest one up. */
export function openSeadragonSource({ width, height, tileSize, levels, tile }: WorkerView) {
  const name = (z: number, x: number, y: number) => `view:${levels.length - 1 - z}/${x}/${y}`
  return {
    ...{ width, height, tileSize, tileOverlap: 0, minLevel: 0, maxLevel: levels.length - 1 },
    getTileUrl: name,
    getTileHashKey: name,
    downloadTileStart(job: TileJob) {
      const [level = 0, x = 0, y = 0] = job.src.slice(5).split('/').map(Number)
      const stop = new AbortController()
      job.userData.stop = stop
      tile({ level, x, y, signal: stop.signal }).then(
        ({ bitmap }) => job.finish(bitmap, null, 'imageBitmap'),
        (error: Error) => job.fail(error.message, null),
      )
    },
    downloadTileAbort: ({ userData }: TileJob) => userData.stop?.abort(),
  }
}
