import { createImageLibrary, type ImageSource } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const library = createImageLibrary([jpegCodec])
export async function run(source: ImageSource, signal: AbortSignal) {
  const image = await library.open(source, { signal })
  return image.resize({ width: 800 }).jpeg().toUint8Array({ signal })
}

// Only the stress client uses this envelope. The first byte selects a group
// size (zero cancels one of two reads) and the second identifies this particular request.
let instance: string | undefined
let pending = 0,
  peak = 0,
  calls = 0
export async function serve(packet: Uint8Array) {
  instance ??= crypto.randomUUID()
  const cancel = packet[0] === 0
  const group = packet[0] || 2
  const data = packet.subarray(2)
  const controller = new AbortController()
  const id = ++calls
  let first = true,
    observed = 0
  const source: ImageSource = {
    size: data.length,
    async read(offset, length) {
      if (first) {
        first = false
        pending++
        peak = Math.max(peak, pending)
        try {
          // Hold the first read until each member has reached the same point.
          for (let tries = 0; peak < group; tries++) {
            if (tries === 500) throw Error('Requests did not overlap')
            await new Promise((resolve) => setTimeout(resolve, 5))
          }
          observed = peak
          if (group === 4) await new Promise((resolve) => setTimeout(resolve, 100))
          if (cancel) controller.abort()
        } finally {
          pending--
        }
      }
      return data.subarray(offset, offset + length)
    },
  }
  const answer = { instance, id, request: packet[1] }
  try {
    const output = await run(source, controller.signal)
    return { answer: { ...answer, peak: observed }, pictures: [output] }
  } catch (error) {
    if (!(error instanceof Error)) throw error
    return { answer: { ...answer, error: error.name } }
  } finally {
    if (!pending) peak = 0
  }
}
