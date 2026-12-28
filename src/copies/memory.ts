import { limitExceeded } from '../errors.ts'
import { isFile } from '../host-globals.ts'
import { damaged, type Store } from './lists.ts'

// Keep a File as slices until the caller actually asks for bytes.
export class MemoryStore implements Store {
  size: number
  readonly initial: Uint8Array | File
  readonly pages: { offset: number; bytes: Uint8Array }[] = []
  constructor(input: Uint8Array | File = new Uint8Array()) {
    this.initial = input
    this.size = input instanceof Uint8Array ? input.length : input.size
  }
  async read(offset: number, size: number) {
    if (offset < 0 || size < 0 || offset + size > this.size || size > 64 * 1024 * 1024) damaged()
    const data = new Uint8Array(size)
    const src = this.initial
    if (src instanceof Uint8Array) data.set(src.subarray(offset, offset + size))
    else if (offset < src.size)
      data.set(new Uint8Array(await src.slice(offset, offset + size).arrayBuffer()))
    for (const p of this.pages) {
      const lo = Math.max(offset, p.offset),
        hi = Math.min(offset + size, p.offset + p.bytes.length)
      if (lo < hi) data.set(p.bytes.subarray(lo - p.offset, hi - p.offset), lo - offset)
    }
    return data
  }
  async write(offset: number, bytes: Uint8Array) {
    this.size = Math.max(this.size, offset + bytes.length)
    if (!isFile(this.initial) && this.size > 384 * 1024 * 1024)
      throw limitExceeded('Give a file for the index. Its bytes exceed 384 MiB.')
    this.pages.push({ offset, bytes })
  }
  async sync() {}
  bytes() {
    if (!(this.initial instanceof Uint8Array)) throw limitExceeded('Read the index as a File.')
    if (!this.pages.length) return this.initial
    const out = new Uint8Array(this.size)
    out.set(this.initial)
    for (const { offset, bytes } of this.pages) out.set(bytes, offset)
    return out
  }
  file() {
    if (!isFile(this.initial)) throw limitExceeded('Read the index as bytes.')
    let file = this.initial
    for (const { offset, bytes } of this.pages)
      file = new File(
        [file.slice(0, offset), Uint8Array.from(bytes), file.slice(offset + bytes.length)],
        file.name,
      )
    return file
  }
}
