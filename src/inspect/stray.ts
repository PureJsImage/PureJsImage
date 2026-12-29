/**
 * Names a file that is no image, although its name often says so: a download that failed, or a
 * checkout without its large files. The text never quotes the file.
 */
export function strayFile(header: Uint8Array): string | undefined {
  if (!header.length) return 'The file is empty. Choose an image or check the download.'
  const text = new TextDecoder().decode(header.subarray(0, 128)).trimStart()
  if (text.startsWith('version https://git-lfs.github.com/spec/'))
    return 'This is a Git LFS pointer. The image is not in this folder yet. Run "git lfs pull" and try again.'
  if (/^(?:<!--.*?-->\s*)?<(?:!doctype html|html|head|body)[\s>]/isu.test(text))
    return 'This is an HTML page, often an error page saved under the name of an image. Check the address and download the image again.'
  if (/^(?:\{\s*["}]|\[\s*[[{\]"])/u.test(text))
    return 'This is JSON text, often an error message saved under the name of an image. Read it as text.'
  if (/\p{L}/u.test(text) && !/[\uFFFD\p{C}]/u.test(text.replace(/[\t\r\n]/gu, '')))
    return 'This looks like text. Choose an image file or check the download.'
}
