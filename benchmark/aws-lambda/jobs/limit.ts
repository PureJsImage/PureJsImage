import { ImageError } from 'purejsimage'
import { convert, explainConvert } from 'purejsimage/convert'

const recipe = { format: 'jpeg', width: 800, quality: 80 } as const

/** Allow only what writing in pieces needs. Collecting the file is refused, and the error offers a sink. */
export async function run(photo: Uint8Array) {
  const { managedMemory } = await explainConvert(photo, recipe, {
    maxManagedBytes: 1,
    destination: 'sink',
  })
  const maxManagedBytes = managedMemory?.requiredBytes
  if (!maxManagedBytes) throw new Error('The plan has no bound')
  const parts: Uint8Array[] = []
  const sink = {
    async write(part: Uint8Array) {
      parts.push(part.slice())
    },
    async close() {},
    async abort() {},
  }
  try {
    await convert(photo, recipe, { maxManagedBytes })
    throw new Error('The limit had no effect')
  } catch (error) {
    if (!(error instanceof ImageError) || error.details?.stage !== 'plan') throw error
    if (!error.details.alternatives?.some(({ change }) => change === 'sink')) throw error
  }
  const answer = await convert(photo, recipe, { maxManagedBytes, sink })
  const picture = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0))
  let offset = 0
  for (const part of parts) {
    picture.set(part, offset)
    offset += part.length
  }
  return { answer: { ...answer, maxManagedBytes }, pictures: [picture] }
}
