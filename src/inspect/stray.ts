import { ftypProbeLength, pdfStart, recognizeInputFormat } from '../input-format.ts'
import type { ScientificOpenContext } from '../scientific/reader.ts'
import type { Discovery } from './discover.ts'

/** SVG has no pixels until the caller draws it. */
export const svgAdvice =
  'This is SVG. Import rasterizeSvg from purejsimage/svg and call await convert(rasterizeSvg(text), { format: "webp", width: 320 }).'

// A compatible AVIF or HEIC brand can follow the first 2 KiB of a media header.
export async function checkHeader(
  context: ScientificOpenContext,
  header: Uint8Array,
  state: Discovery,
  known: Discovery['recognized'],
) {
  const { source } = context.primary
  const length = ftypProbeLength(header, source.size)
  if (length > header.length) {
    header = await source.read(0, length, context)
    known = recognizeInputFormat(header)
  }
  if (known) {
    state.recognized = known
    if (known.name === 'SVG') state.signatureMessage = svgAdvice
  } else state.stray = strayFile(header)
  return header
}

/**
 * Names a file that is no image, although its name often says so: a download that failed, or a
 * checkout without its large files. The text never quotes the file.
 */
export function strayFile(header: Uint8Array): {
  input: NonNullable<import('../errors.ts').ImageErrorDetails['input']>
  message?: string
} {
  if (!header.length)
    return { input: 'empty', message: 'The file is empty. Choose an image or check the download.' }
  const head = String.fromCharCode(...header.subarray(0, 16))
  // A Word document can be a ZIP or a compound file. Neither signature proves it is Word.
  if (
    head.startsWith('PK\x03\x04') ||
    head.startsWith('PK\x05\x06') ||
    head.startsWith('7z\xbc\xaf\x27\x1c') ||
    head.startsWith('Rar!\x1a\x07') ||
    head.startsWith('\x1f\x8b\x08')
  )
    return { input: 'archive' }
  if (head.startsWith('\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1')) return { input: 'compound' }
  if (head.startsWith('RIFF')) {
    if (head.startsWith('AVI ', 8)) return { input: 'video' }
    if (head.startsWith('WAVE', 8)) return { input: 'audio' }
  }
  if (head.startsWith('fLaC')) return { input: 'audio' }
  if (head.startsWith('ID3')) {
    // Look after the tag, since a song can have a JPEG cover inside it.
    let size = 0
    for (const byte of header.subarray(6, 10)) size = size * 128 + byte
    const end = 10 + size + (header[3] === 4 && (header[5] ?? 0) & 16 ? 10 : 0)
    if (header[end] === 255 && header[end + 1] === 216 && header[end + 2] === 255)
      return { input: 'unknown' }
    return { input: 'audio' }
  }
  if (head.startsWith('OggS') || /^ftyp(?:isom|mp4[12]|M4[AV] |qt {2})/u.test(head.slice(4)))
    return { input: 'media' }
  const text = new TextDecoder().decode(header.subarray(0, 128)).trimStart()
  if (text.startsWith('version https://git-lfs.github.com/spec/'))
    return {
      input: 'text',
      message:
        'This is a Git LFS pointer. The image is not in this folder yet. Run "git lfs pull" and try again.',
    }
  if (/^(?:<!--.*?-->\s*)?<(?:!doctype html|html|head|body)[\s>]/isu.test(text))
    return {
      input: 'html',
      message:
        'This is an HTML page, often an error page saved under the name of an image. Check the address and download the image again.',
    }
  if (/^(?:\{\s*["}]|\[\s*[[{\]"])/u.test(text))
    return {
      input: 'text',
      message:
        'This is JSON text, often an error message saved under the name of an image. Read it as text.',
    }
  // A PDF can start after a print job header and several lines of plain text.
  if (pdfStart(header) > 0) return { input: 'unknown' }
  if (/\p{L}/u.test(text) && !/[\uFFFD\p{C}]/u.test(text.replace(/[\t\r\n]/gu, '')))
    return {
      input: 'text',
      message: 'This looks like text. Choose an image file or check the download.',
    }
  return { input: 'unknown' }
}
