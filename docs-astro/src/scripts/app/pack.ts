// Text inside a link: compressed, in letters that a URL keeps. Reading it runs nothing.
const toBase64 = (bytes: Uint8Array) =>
  btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')

const fromBase64 = (text: string) =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (letter) =>
    letter.charCodeAt(0),
  )

const through = (bytes: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream) =>
  new Blob([bytes]).stream().pipeThrough(stream)

export async function pack(text: string) {
  const packed = through(new TextEncoder().encode(text), new CompressionStream('deflate-raw'))
  return toBase64(new Uint8Array(await new Response(packed).arrayBuffer()))
}

export class TooLong extends Error {}

/** A few letters can hold gigabytes, so stop when the text gets longer than `most` letters. */
export async function unpack(text: string, most: number) {
  const reader = through(fromBase64(text), new DecompressionStream('deflate-raw')).getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let plain = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return plain + decoder.decode()
    plain += decoder.decode(value, { stream: true })
    if (plain.length > most) {
      await reader.cancel()
      throw new TooLong('This link holds too much text.')
    }
  }
}
