import { compressPhoto } from '../../../examples/jpeg-upload/browser.ts'

export async function receive(request: unknown): Promise<void> {
  if (
    !request ||
    typeof request !== 'object' ||
    !('file' in request) ||
    !(request.file instanceof Blob) ||
    !('maxBytes' in request) ||
    (request.maxBytes !== 100_000 && request.maxBytes !== 50_000)
  ) {
    self.postMessage(null)
    return
  }

  try {
    const result = await compressPhoto(request.file, request.maxBytes)
    self.postMessage(new Blob([Uint8Array.from(result.data)], { type: 'image/jpeg' }))
  } catch {
    self.postMessage(null)
  }
}
