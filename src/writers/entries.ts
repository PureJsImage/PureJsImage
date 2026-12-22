import { crc32 } from '../codecs/crc32.ts'
import { invalidInput } from '../errors.ts'
import type { ImageSink } from '../sink.ts'

/** Takes the files of an output that is more than one file. Names use `/` between folders. */
export interface EntrySink {
  /** Store a new file. The bytes may change after the call has finished. */
  put(name: string, bytes: Uint8Array): Promise<void>
  close(): Promise<void>
  /** Remove what was stored. */
  abort(reason: unknown): Promise<void>
}

export function checkEntryName(name: string) {
  if (
    name.split('/').some((part) => !part || part === '.' || part === '..' || /[\\\0:]/u.test(part))
  )
    throw invalidInput(`${JSON.stringify(name)} is not a file name inside the output`)
}

/** Keep every file in memory. */
export function mapEntries(files: Map<string, Uint8Array> = new Map()): EntrySink & {
  readonly files: Map<string, Uint8Array>
} {
  return {
    files,
    async put(name, bytes) {
      checkEntryName(name)
      if (files.has(name)) throw invalidInput(`${name} is already in the output`)
      files.set(name, Uint8Array.from(bytes))
    },
    async close() {},
    async abort() {
      files.clear()
    },
  }
}

const zip64 = 0xffff_ffff

/** One ZIP file, written from start to end. Entries are not compressed again. */
export function zipEntries(sink: ImageSink): EntrySink {
  const names = new Set<string>()
  const directory: Uint8Array[] = []
  let position = 0
  const write = async (bytes: Uint8Array) => {
    await sink.write(bytes)
    position += bytes.length
  }
  return {
    async put(name, bytes) {
      checkEntryName(name)
      if (names.has(name)) throw invalidInput(`${name} is already in the output`)
      if (bytes.length >= zip64) throw invalidInput(`${name} is too large for one entry`)
      names.add(name)
      const text = new TextEncoder().encode(name)
      const far = position >= zip64
      // Local header, then the same fields again for the directory at the end.
      const local = new Uint8Array(30 + text.length)
      const central = new Uint8Array(46 + text.length + (far ? 12 : 0))
      const checksum = crc32(bytes)
      const common = (view: DataView, at: number) => {
        view.setUint16(at, far ? 45 : 20, true)
        view.setUint16(at + 2, 0x0800, true) // Names are UTF-8.
        view.setUint16(at + 8, 0x21, true) // 1 January 1980, so that equal images give equal files.
        view.setUint32(at + 10, checksum, true)
        view.setUint32(at + 14, bytes.length, true)
        view.setUint32(at + 18, bytes.length, true)
        view.setUint16(at + 22, text.length, true)
      }
      const localView = new DataView(local.buffer)
      localView.setUint32(0, 0x04034b50, true)
      common(localView, 4)
      local.set(text, 30)
      const view = new DataView(central.buffer)
      view.setUint32(0, 0x02014b50, true)
      view.setUint16(4, 45, true)
      common(view, 6)
      view.setUint32(42, far ? zip64 : position, true)
      central.set(text, 46)
      if (far) {
        view.setUint16(30, 12, true)
        view.setUint16(46 + text.length, 1, true)
        view.setUint16(48 + text.length, 8, true)
        view.setBigUint64(50 + text.length, BigInt(position), true)
      }
      directory.push(central)
      await write(local)
      await write(bytes)
    },
    async close() {
      const start = position
      const count = directory.length
      for (const entry of directory) await write(entry)
      const size = position - start
      if (count >= 0xffff || start >= zip64 || size >= zip64) {
        const end = new DataView(new ArrayBuffer(76))
        const at = BigInt(position)
        end.setUint32(0, 0x06064b50, true)
        end.setBigUint64(4, 44n, true)
        end.setUint16(12, 45, true)
        end.setUint16(14, 45, true)
        end.setBigUint64(24, BigInt(count), true)
        end.setBigUint64(32, BigInt(count), true)
        end.setBigUint64(40, BigInt(size), true)
        end.setBigUint64(48, BigInt(start), true)
        end.setUint32(56, 0x07064b50, true)
        end.setBigUint64(64, at, true)
        end.setUint32(72, 1, true)
        await write(new Uint8Array(end.buffer))
      }
      const end = new DataView(new ArrayBuffer(22))
      end.setUint32(0, 0x06054b50, true)
      end.setUint16(8, Math.min(count, 0xffff), true)
      end.setUint16(10, Math.min(count, 0xffff), true)
      end.setUint32(12, Math.min(size, zip64), true)
      end.setUint32(16, Math.min(start, zip64), true)
      await write(new Uint8Array(end.buffer))
      await sink.close()
    },
    abort: (reason) => sink.abort(reason),
  }
}
