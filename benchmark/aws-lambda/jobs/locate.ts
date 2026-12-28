import { locate } from 'purejsimage'

/** The input holds two files, a crop and the photo it came from. */
export async function run(file: Uint8Array) {
  const split = new DataView(file.buffer, file.byteOffset).getUint32(0) + 4
  const found = await locate(file.subarray(4, split), { in: file.subarray(split) })
  const answer = found.answer === 'yes' ? found.corners : found.reason
  return { answer: [found.answer, answer], pictures: [] }
}
