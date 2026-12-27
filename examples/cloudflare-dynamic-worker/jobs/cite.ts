import { cite } from 'purejsimage/cite'

export { cite, openCitation } from 'purejsimage/cite'

export async function run(file: Uint8Array) {
  const { picture, ...answer } = await cite(file, {
    find: '23.4',
    near: '5.8 GHz',
    page: 1,
    format: 'png',
    limits: { maxWorkingBytes: 32_000_000, maxPageSteps: 50_000_000 },
  })
  return { answer, pictures: picture ? [picture.bytes] : [] }
}
