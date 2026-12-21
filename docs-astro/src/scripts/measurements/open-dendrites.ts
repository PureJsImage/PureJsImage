import { inflateBlock } from '../../../../src/scientific/formats/deflate-block.ts'
import { digest } from '../../../../src/scientific/ome-zarr/verify.ts'
import { dendritesBytes, dendritesCompressed, dendritesHash } from './conversion-model.ts'

export async function openDendrites(file: File, signal: AbortSignal) {
  if (file.size !== dendritesCompressed) throw new Error('Unexpected Leica example size.')
  const gzip = new Uint8Array(await file.arrayBuffer())
  if ((await digest(gzip, { signal })) !== dendritesHash)
    throw new Error('The Leica example has changed. Retry or use a local LIF.')
  const bytes = new Uint8Array(dendritesBytes)
  await inflateBlock('Leica example', gzip, bytes, signal, 'gzip')
  return new File([bytes], 'dendrites.lif')
}
