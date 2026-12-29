import { convert } from 'purejsimage/convert'

export async function run(photo: Uint8Array) {
  const { bytes, ...answer } = await convert(photo, { format: 'jpeg', width: 800, quality: 80 })
  return { answer, pictures: [bytes] }
}
