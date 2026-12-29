import { findChanges } from 'purejsimage/changes'

/** The input holds two screenshots. The answer lists the changed parts and shows them. */
export async function run(file: Uint8Array) {
  const split = new DataView(file.buffer, file.byteOffset).getUint32(0) + 4
  const report = await findChanges(file.subarray(4, split), file.subarray(split), { sheet: true })
  if (report.kind !== 'pictures') throw new Error('Expected two pictures')
  const answer = report.pictures.map(({ verdict, changes }) => [verdict, changes])
  return { answer, pictures: report.sheet ? [report.sheet.bytes] : [] }
}
