import { cite } from 'purejsimage/cite/pdf'

export async function run(file: Uint8Array) {
  const { picture, ...answer } = await cite(file, {
    find: '23.4',
    near: 'fan A high power',
    format: 'png',
  })
  return { answer, pictures: picture ? [picture.bytes] : [] }
}
