import { sampleBytes } from '../scientific-samples.ts'
import type { LocalFile, Sample, Source } from './model.ts'

async function photo(signal: AbortSignal, jxl = false) {
  const name = jxl ? 'jpegxl-animation.jxl' : 'old-faithful.jpg'
  const response = await fetch(`/demo-data/${name}`, {
    integrity: jxl
      ? 'sha256-gOipEOJ+fnHvLWmT3ge4BYxenCn5wqcNzwZvB6dpAMo='
      : 'sha256-hpCxMFDXcL/sNMkxGD1aNsXeZWTbg6bPuufZdQEC07E=',
    credentials: 'omit',
    signal,
  })
  if (!response.ok) throw new Error('Could not open the photo.')
  return new File([await response.arrayBuffer()], name)
}

async function stack(signal: AbortSignal) {
  const { fetchExample } = await import('../measurements/fetch-stack.ts')
  const { openDendrites } = await import('../measurements/open-dendrites.ts')
  return openDendrites(await fetchExample('leica', signal), signal)
}

export async function examples(kind: Sample, signal: AbortSignal): Promise<LocalFile[]> {
  const files: LocalFile[] = []
  const collection = kind === 'collection'
  const add = (input: File, name = input.name) => files.push({ input, name })
  const data = async (file: string, name: string) =>
    new File([await sampleBytes(file, signal)], name)
  if (kind === 'photo' || collection) add(await photo(signal))
  if (kind === 'jxl') add(await photo(signal, true))
  if (kind === 'hela' || collection) add(await data('hela/hela-z.gsf', 'hela-z.gsf'))
  if (kind === 'header' || kind === 'apple' || collection) {
    const prefix = collection ? 'apple/' : ''
    const header = await data('apple/square.hdr', 'square.hdr')
    add(header, prefix + header.name)
    if (kind !== 'header') add(await data('apple/square.bin', 'square.bin'), `${prefix}square.bin`)
    if (collection) add(header, 'missing/square.hdr')
  }
  if (kind === 'leica' || collection) add(await stack(signal))
  signal.throwIfAborted()
  return files
}

export function sourceFor(sample: Sample | 'local', primary: string): Source {
  if (sample !== 'collection') return sample
  switch (primary) {
    case 'old-faithful.jpg':
      return 'photo'
    case 'hela-z.gsf':
      return 'hela'
    case 'apple/square.hdr':
      return 'apple'
    case 'missing/square.hdr':
      return 'control'
    case 'dendrites.lif':
      return 'leica'
    default:
      return 'local'
  }
}
