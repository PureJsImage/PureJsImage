import type { DeflateEncoder } from '../runtime.ts'
import { adler, compressor, trailer, windowSize } from './deflate.ts'

export function createDeflateEncoder(onData: (chunk: Uint8Array) => Promise<void>): DeflateEncoder {
  const encode = compressor()
  const block = new Uint8Array(windowSize)
  let count = 0,
    sum = 1,
    header = true,
    finished = false
  async function flush(last: boolean) {
    const input = block.subarray(0, count)
    const output = new Uint8Array(count + 32)
    const at = encode(input, output, header, last)
    sum = adler(input, sum)
    if (last) trailer(output, at, sum)
    count = 0
    header = false
    await onData(output.subarray(0, last ? at + 4 : at))
  }
  function check() {
    if (finished) throw Error('Deflate encoder is already finished')
  }
  return {
    async write(data) {
      check()
      for (let i = 0; i < data.length; ) {
        if (count === windowSize) {
          await flush(false)
          check()
        }
        const n = Math.min(windowSize - count, data.length - i)
        block.set(data.subarray(i, i + n), count)
        count += n
        i += n
      }
    },
    async finish() {
      check()
      finished = true
      await flush(true)
    },
    async abort() {
      finished = true
    },
  }
}
