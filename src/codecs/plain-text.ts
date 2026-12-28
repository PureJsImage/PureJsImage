/** Short UTF-8 text without TextDecoder. Damaged text throws. */
export function utf8Text(bytes: Uint8Array) {
  let text = ''
  for (const byte of bytes) text += `%${byte.toString(16).padStart(2, '0')}`
  return decodeURIComponent(text).replace(/^\uFEFF/u, '')
}

/** Short big-endian UTF-16 text without its byte order mark. The answer is the one of TextDecoder. */
export function utf16Text(bytes: Uint8Array) {
  let text = ''
  for (let i = 0; i + 1 < bytes.length; i += 2)
    text += String.fromCharCode((bytes[i] ?? 0) * 256 + (bytes[i + 1] ?? 0))
  // Half of a letter at the end gives one replacement character.
  if (bytes.length % 2) text = `${text.replace(/[\ud800-\udbff]$/u, '')}\ufffd`
  return text.replace(/\p{Cs}/gu, '\ufffd')
}
