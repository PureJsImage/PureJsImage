import { dendritesCompressed, dendritesFile } from './conversion-model.ts'

export async function fetchExample(kind: 'leica' | 'practice', signal: AbortSignal) {
  const leica = kind === 'leica'
  const response = await fetch(leica ? dendritesFile : '/measurements/v1/channels.lif', {
    signal,
    credentials: 'omit',
  })
  if (!response.ok || !response.body) throw new Error('Missing example.')
  const data = new Uint8Array(leica ? dendritesCompressed : 2419)
  const reader = response.body.getReader()
  let length = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    if (length + value.length > data.length) {
      await reader.cancel()
      throw new Error('Oversized example.')
    }
    data.set(value, length)
    length += value.length
  }
  if (length !== data.length) throw new Error('Incomplete example.')
  return new File([data], leica ? 'dendrites.lif.gz' : 'channels.lif')
}
