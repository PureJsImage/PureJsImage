import { constants, type FileHandle, open, rm, stat } from 'node:fs/promises'
import { invalidInput } from './errors.ts'
import { localFiles } from './node-source.ts'
import type { ImageSink } from './sink.ts'
import { checkPatch, Uint8ArraySink } from './sink.ts'
import type { ImageSource } from './source.ts'

export class BufferSink implements ImageSink {
  readonly #sink = new Uint8ArraySink()

  write(chunk: Uint8Array): Promise<void> {
    return this.#sink.write(chunk)
  }

  patch(offset: number, bytes: Uint8Array): Promise<void> {
    return this.#sink.patch(offset, bytes)
  }

  close(): Promise<void> {
    return this.#sink.close()
  }

  abort(reason: unknown): Promise<void> {
    return this.#sink.abort(reason)
  }

  toBuffer(): Uint8Array {
    const data = this.#sink.toUint8Array()
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  }
}

type FileIdentity = { dev: bigint; ino: bigint }

const sameFile = (a: FileIdentity, b: FileIdentity) => a.dev === b.dev && a.ino === b.ino

async function pathMatchesFile(path: string, file: FileIdentity) {
  try {
    return sameFile(await stat(path, { bigint: true }), file)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}

// Pipes and terminals refuse a position. Without one, bytes go to the end of what was written.
async function writeAll(file: FileHandle, bytes: Uint8Array, position?: number) {
  let offset = 0
  while (offset < bytes.byteLength) {
    const { bytesWritten } = await file.write(
      bytes,
      offset,
      bytes.byteLength - offset,
      position === undefined ? null : position + offset,
    )
    if (bytesWritten === 0) throw new Error('File sink could not make write progress')
    offset += bytesWritten
  }
}

export class FileSink implements ImageSink {
  readonly #path: string
  #handle: FileHandle | undefined
  #length = 0

  readonly #input: ReturnType<typeof localFiles.get>
  constructor(path: string, source?: ImageSource) {
    this.#path = path
    this.#input = source && localFiles.get(source)
  }

  async write(chunk: Uint8Array): Promise<void> {
    if (!this.#handle) {
      const flags = this.#input ? constants.O_CREAT | constants.O_WRONLY : 'w'
      const file = await open(this.#path, flags)
      try {
        if (this.#input) {
          // An upload may have been replaced since open(). Protect both files and their aliases.
          const output = await file.stat({ bigint: true })
          if (sameFile(output, this.#input) || (await pathMatchesFile(this.#input.path, output)))
            throw invalidInput('Output path must differ from the input file')
          await file.truncate(0)
        }
        // Only attach a handle once abort() can safely remove partial output.
        this.#handle = file
        this.#length = 0
      } catch (error) {
        await file.close()
        throw error
      }
    }
    await writeAll(this.#handle, chunk)
    this.#length += chunk.byteLength
  }

  async patch(offset: number, bytes: Uint8Array): Promise<void> {
    checkPatch(offset, bytes, this.#length)
    if (this.#handle) await writeAll(this.#handle, bytes, offset)
  }

  async close(): Promise<void> {
    await this.#handle?.close()
    this.#handle = undefined
  }

  async abort(): Promise<void> {
    if (!this.#handle) return
    try {
      const output = await this.#handle.stat({ bigint: true })
      // A newer writer may already have renamed its result over this path.
      if (await pathMatchesFile(this.#path, output)) await rm(this.#path, { force: true })
    } finally {
      await this.close()
    }
  }
}
