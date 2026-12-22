import type { ImageView } from '../view/view.ts'
import type { ZarrStore } from '../writers/view-store.ts'

/**
 * A view as an OME-Zarr 0.5 image, without writing files. The chunks are the tiles of the view with
 * their exact samples, not compressed. The view stays open until you close it.
 */
export function zarrStore(view: ImageView): ZarrStore {
  let store: ZarrStore | undefined
  return {
    async get(key, options) {
      const { viewStore } = await import('../writers/view-store.ts')
      store ??= viewStore(view)
      return store.get(key, options)
    },
  }
}
