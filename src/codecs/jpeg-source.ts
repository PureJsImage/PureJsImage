import { invalidInput, limitExceeded, truncatedInput } from '../errors.ts'
import { BufferedSource, hasStableSourceBuffers, type ImageSource, readExactly } from '../source.ts'

const terminalRestartError = () => invalidInput('JPEG terminal restart must be followed by EOI')
const bufferBytes = 65_536

// A baseline scan visits each page once. Read whole pages so BufferedSource
// can skip its four-page cache after the header. Keep the entropy window
// unchanged, including the number of bytes available for restart recovery.
const pageBytes = 262_144

// Some encoders pad past the declared height with more restart intervals.
// After a complete final interval, look for EOI within one input window.
// Never skip another scan or accept an out-of-order padding marker.
export function finishRestartPadding(data: Uint8Array, offset: number, marker: number): void {
  const limit = offset + bufferBytes - 2
  const end = Math.min(data.length, limit)
  const first = offset
  let start = offset
  let length = 0
  while (offset < end) {
    if (data[offset++] !== 0xff) continue
    const size = offset - 1 - start
    while (offset < end && data[offset] === 0xff) offset++
    if (offset === end) break
    const next = data[offset++]
    if (next === 0) continue
    if (next === 0xd9 && start === first && !size) return
    // Only repeated padding is safe to ignore. One stray interval or
    // different data in the next interval may mean the height is wrong.
    if (!size || (length && size !== length) || (!length && next === 0xd9))
      throw terminalRestartError()
    for (let i = 0; i < length; i++)
      if (data[start + i] !== data[first + i]) throw terminalRestartError()
    length = size
    if (next === 0xd9) return
    marker = 0xd0 + ((marker + 1) & 7)
    if (next !== marker)
      throw invalidInput('Unexpected marker after the last JPEG row. Export the image again.')
    start = offset
  }
  if (end === limit)
    throw invalidInput('JPEG restart padding exceeds 64 KiB. Export the image again.')
  throw truncatedInput('JPEG end marker is missing')
}

export interface JpegRestartPoint {
  readonly marker: number
  readonly mcu: number
  readonly offset: number
}

export interface JpegEntropyIndex {
  readonly endOffset: number
  readonly restart?: JpegRestartPoint
  readonly restartCount: number
}

export class JpegUnexpectedRestart extends Error {
  readonly marker: number

  constructor(marker: number) {
    super(`Unexpected JPEG restart marker ${marker - 0xd0}`)
    this.name = 'JpegUnexpectedRestart'
    this.marker = marker
  }
}
export class JpegUnexpectedScanBoundary extends Error {
  readonly marker: number
  readonly offset: number

  constructor(marker: number, offset: number) {
    super(`Unexpected JPEG scan boundary ff${marker.toString(16)}`)
    this.name = 'JpegUnexpectedScanBoundary'
    this.marker = marker
    this.offset = offset
  }
}

/**
 * Bounded source buffer for JPEG entropy decoding. Call refill() at MCU boundaries;
 * bit reads remain synchronous inside the MCU hot loop. Bytes in memory are read in place.
 */
export class JpegEntropyReader {
  readonly #source: ImageSource | undefined
  readonly #size: number
  readonly #buffer: Uint8Array
  readonly #tolerant: boolean
  readonly #recoverScanBoundary: boolean
  readonly #sequential: boolean
  #page: Uint8Array | undefined
  #bufferStart = 0
  #offset = 0
  #end = 0
  // Only the low bitCount bits are live. Every read masks its result, so
  // appending a byte can leave consumed bits in the high end of this int32.
  #bits = 0
  #ended = false
  #bitCount = 0

  constructor(
    source: ImageSource | Uint8Array,
    offset: number,
    tolerant = false,
    recoverScanBoundary = false,
    sequential = false,
  ) {
    const memory = source instanceof Uint8Array
    this.#size = memory ? source.byteLength : source.size
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > this.#size) {
      throw invalidInput(`Invalid JPEG entropy offset: ${offset}`)
    }
    if (memory) {
      this.#buffer = source
      this.#offset = offset
      this.#end = this.#size
    } else {
      this.#source = source
      this.#buffer = new Uint8Array(bufferBytes)
      this.#bufferStart = offset
    }
    this.#sequential =
      sequential &&
      source instanceof BufferedSource &&
      offset < pageBytes &&
      source.size > 4 * pageBytes
    this.#tolerant = tolerant
    this.#recoverScanBoundary = recoverScanBoundary
  }

  startScan(offset: number): void {
    const relative = offset - this.#bufferStart
    if (relative >= 0 && relative <= this.#end) {
      this.#offset = relative
    } else {
      this.#page = undefined
      this.#bufferStart = offset
      this.#offset = 0
      this.#end = 0
    }
    this.#bits = 0
    this.#bitCount = 0
    this.#ended = false
  }

  // Borrow the unread bytes until the next refill
  get window(): Uint8Array {
    return this.#buffer.subarray(this.#offset, this.#end)
  }

  get available(): number {
    return this.#end - this.#offset
  }

  get needsMcuRefill(): boolean {
    return this.available < 8_192 && this.#bufferStart + this.#end < this.#size
  }

  get position(): number {
    return this.#bufferStart + this.#offset
  }
  get ended(): boolean {
    return this.#ended
  }

  async refill(): Promise<void> {
    if (!this.#source) return
    if (this.#offset > 0) {
      this.#buffer.copyWithin(0, this.#offset, this.#end)
      this.#bufferStart += this.#offset
      this.#end -= this.#offset
      this.#offset = 0
    }
    const end = Math.min(bufferBytes, this.#size - this.#bufferStart)
    while (this.#end < end) {
      const position = this.#bufferStart + this.#end
      const remaining = end - this.#end
      if (this.#sequential && position % pageBytes === 0 && position + pageBytes <= this.#size) {
        const data = await readExactly(this.#source, position, pageBytes)
        this.#page = hasStableSourceBuffers(this.#source) ? data : Uint8Array.from(data)
      }
      // Stop at the end of the cached header page. A short last page uses the usual small reads.
      const length =
        this.#sequential && position < pageBytes
          ? Math.min(remaining, pageBytes - position)
          : remaining
      const bytes = this.#page
        ? this.#page.subarray(0, length)
        : await readExactly(this.#source, position, length)
      this.#buffer.set(bytes, this.#end)
      this.#end += bytes.length
      if (this.#page)
        this.#page =
          bytes.length === this.#page.length ? undefined : this.#page.subarray(bytes.length)
    }
  }

  #tryFillBits(): boolean {
    if (this.#offset >= this.#end) return false
    const value = this.#buffer[this.#offset] ?? 0
    if (value === 0xff) {
      if (this.#offset + 1 >= this.#end) return false
      if (this.#buffer[this.#offset + 1] !== 0) return false
      this.#offset += 2
    } else {
      this.#offset += 1
    }
    this.#bits = (this.#bits << 8) | value
    this.#bitCount += 8
    return true
  }

  #fillBits(): void {
    if (this.#tryFillBits()) return
    if (this.#offset >= this.#end) throw truncatedInput('JPEG entropy data is truncated')
    const value = this.#buffer[this.#offset] ?? 0
    this.#offset += 1
    if (value === 0xff) {
      if (this.#offset >= this.#end) throw truncatedInput('JPEG entropy byte stuffing is truncated')
      const stuffed = this.#buffer[this.#offset] ?? 0
      this.#offset += 1
      if (this.#tolerant && stuffed >= 0xd0 && stuffed <= 0xd7) {
        throw new JpegUnexpectedRestart(stuffed)
      }
      if (this.#recoverScanBoundary && (stuffed === 0xc4 || stuffed === 0xda || stuffed === 0xd9)) {
        throw new JpegUnexpectedScanBoundary(stuffed, this.position - 2)
      }
      if (stuffed !== 0) throw invalidInput(`Unexpected JPEG marker ff${stuffed.toString(16)}`)
    }
    this.#bits = (this.#bits << 8) | value
    this.#bitCount += 8
  }

  readAcPrefix(table: Int32Array): number {
    if (this.#bitCount < 8 && !this.#tryFillBits()) return 0
    const packed = table[(this.#bits >>> (this.#bitCount - 8)) & 255] ?? 0
    this.#bitCount -= packed & 15
    return packed
  }

  // Most Huffman symbols fit in eight bits. The prefix length is already
  // buffered on a hit, so consuming it needs no second refill or skip loop.
  readHuffmanPrefix(lengths: Uint8Array, symbols: Uint8Array): number {
    if (this.#bitCount < 8 && !this.#tryFillBits()) return -1
    const prefix = (this.#bits >>> (this.#bitCount - 8)) & 255
    const length = lengths[prefix] ?? 0
    if (length === 0) return -1
    this.#bitCount -= length
    return symbols[prefix] ?? 0
  }

  readBit(): number {
    if (this.#bitCount === 0) this.#fillBits()
    this.#bitCount -= 1
    return (this.#bits >>> this.#bitCount) & 1
  }

  readBits(length: number): number {
    let value = 0
    let remaining = length
    while (remaining > 0) {
      if (this.#bitCount === 0) this.#fillBits()
      const take = Math.min(remaining, this.#bitCount)
      const shift = this.#bitCount - take
      value = (value << take) | ((this.#bits >>> shift) & ((1 << take) - 1))
      this.#bitCount -= take
      remaining -= take
    }
    return value
  }

  skipBits(length: number): void {
    let remaining = length
    while (remaining > 0) {
      if (this.#bitCount === 0) this.#fillBits()
      const take = Math.min(remaining, this.#bitCount)
      this.#bitCount -= take
      remaining -= take
    }
  }

  skipRemainingAc(fastLengths: Uint8Array, fastSymbols: Uint8Array, startIndex: number): number {
    let index = startIndex
    let bits = this.#bits
    let bitCount = this.#bitCount
    let offset = this.#offset
    const buffer = this.#buffer
    const end = this.#end
    while (index < 64) {
      while (bitCount < 8) {
        if (offset >= end) {
          this.#bits = bits
          this.#bitCount = bitCount
          this.#offset = offset
          return index
        }
        const value = buffer[offset] ?? 0
        if (value === 0xff) {
          if (offset + 1 >= end) {
            this.#bits = bits
            this.#bitCount = bitCount
            this.#offset = offset
            return index
          }
          if (buffer[offset + 1] !== 0) {
            this.#bits = bits
            this.#bitCount = bitCount
            this.#offset = offset
            return index
          }
          offset += 2
        } else {
          offset += 1
        }
        bits = (bits << 8) | value
        bitCount += 8
      }
      const prefix = (bits >>> (bitCount - 8)) & 255
      const huffmanLength = fastLengths[prefix] ?? 0
      if (huffmanLength === 0) {
        this.#bits = bits
        this.#bitCount = bitCount
        this.#offset = offset
        return index
      }
      const symbol = fastSymbols[prefix] ?? 0
      const extra = symbol & 15
      let remaining = huffmanLength + extra
      while (remaining > 0) {
        if (bitCount === 0) {
          this.#bits = bits
          this.#bitCount = bitCount
          this.#offset = offset
          this.#fillBits()
          bits = this.#bits
          bitCount = this.#bitCount
          offset = this.#offset
        }
        const take = remaining < bitCount ? remaining : bitCount
        bitCount -= take
        remaining -= take
      }
      if (extra === 0) {
        if (symbol >>> 4 !== 15) {
          this.#bits = bits
          this.#bitCount = bitCount
          this.#offset = offset
          return -1
        }
        index += 16
        continue
      }
      index += (symbol >>> 4) + 1
      if (index > 64) {
        this.#bits = bits
        this.#bitCount = bitCount
        this.#offset = offset
        throw invalidInput('JPEG AC coefficient exceeds its block')
      }
    }
    this.#bits = bits
    this.#bitCount = bitCount
    this.#offset = offset
    return -1
  }

  receiveAndExtend(length: number): number {
    if (length === 0) return 0
    const value = this.readBits(length)
    // A leading zero denotes a negative amplitude. Apply the JPEG bias
    // under a sign mask so either polarity takes the same path.
    const negative = (value - (1 << (length - 1))) >> 31
    return value + (negative & ((-1 << length) + 1))
  }

  restart(expected: number): number {
    this.#bits = 0
    this.#bitCount = 0
    if (!this.#tolerant) {
      const start = this.#offset
      while (this.#offset < this.#end && this.#buffer[this.#offset] === 0xff) this.#offset += 1
      if (this.#offset >= this.#end) throw truncatedInput('JPEG restart marker is truncated')
      const marker = this.#buffer[this.#offset] ?? 0
      this.#offset += 1
      if (this.#offset < start + 2 || marker !== 0xd0 + (expected & 7)) {
        throw invalidInput(`Expected JPEG restart marker ${expected & 7}`)
      }
      return marker
    }
    const recoveryEnd = Math.min(this.#end, this.#offset + bufferBytes)
    while (this.#offset < recoveryEnd) {
      if (this.#buffer[this.#offset] !== 0xff) {
        this.#offset += 1
        continue
      }
      this.#offset += 1
      while (this.#offset < recoveryEnd && this.#buffer[this.#offset] === 0xff) this.#offset += 1
      if (this.#offset >= recoveryEnd) break
      const marker = this.#buffer[this.#offset] ?? 0
      this.#offset += 1
      if (marker === 0) continue
      if (marker === 0xd9) {
        this.#ended = true
        return marker
      }
      if (marker >= 0xd0 && marker <= 0xd7) return marker
      throw invalidInput(`Expected JPEG restart marker ${expected & 7}`)
    }
    throw invalidInput('JPEG restart recovery exceeded 64 KiB')
  }

  scanEnd(): number {
    this.#bits = 0
    this.#bitCount = 0
    if (this.#offset >= this.#end || this.#buffer[this.#offset] !== 0xff) {
      throw invalidInput('JPEG scan contains trailing entropy data')
    }
    return this.position
  }

  async finish(expectedTerminalRestart?: number): Promise<void> {
    this.#bits = 0
    this.#bitCount = 0
    if (this.#ended) return
    let terminalRestartConsumed = false
    while (true) {
      if (this.available < 4) await this.refill()
      if (this.#offset >= this.#end) throw truncatedInput('JPEG end marker is missing')
      if (this.#buffer[this.#offset] !== 0xff) {
        if (terminalRestartConsumed) throw terminalRestartError()
        this.#offset += 1
        continue
      }
      this.#offset += 1
      while (true) {
        if (this.#offset >= this.#end) {
          await this.refill()
          if (this.#offset >= this.#end) throw truncatedInput('JPEG end marker is truncated')
        }
        if (this.#buffer[this.#offset] !== 0xff) break
        this.#offset += 1
      }
      const marker = this.#buffer[this.#offset] ?? 0
      this.#offset += 1
      if (marker === 0 && !terminalRestartConsumed) continue
      if (marker === 0xd9) return
      if (marker === expectedTerminalRestart && !terminalRestartConsumed) {
        if (
          this.#tolerant &&
          (this.#buffer[this.#offset] !== 0xff || this.#buffer[this.#offset + 1] === 0)
        ) {
          await this.refill()
          finishRestartPadding(this.window, 0, marker)
          return
        }
        terminalRestartConsumed = true
        continue
      }
      throw invalidInput('Baseline JPEG contains additional unsupported scans')
    }
  }
}

export const indexJpegEntropy = async (
  source: ImageSource,
  scanOffset: number,
  restartInterval: number,
  maximumRestarts = Number.MAX_SAFE_INTEGER,
  targetMcu = Number.MAX_SAFE_INTEGER,
  tolerant = false,
): Promise<JpegEntropyIndex> => {
  let position = scanOffset
  let restart = 0
  let restartPoint: JpegRestartPoint | undefined
  let markerPrefix = false
  while (position < source.size) {
    const length = Math.min(bufferBytes, source.size - position)
    const data = await source.read(position, length)
    if (data.byteLength !== length) {
      throw truncatedInput(
        `Expected ${length} JPEG entropy bytes at offset ${position}, received ${data.byteLength}`,
      )
    }
    for (let offset = 0; offset < data.byteLength; offset += 1) {
      const value = data[offset] ?? 0
      if (!markerPrefix) {
        markerPrefix = value === 0xff
        continue
      }
      if (value === 0xff) continue
      markerPrefix = false
      if (value === 0) continue
      const markerPosition = position + offset + 1
      if (value >= 0xd0 && value <= 0xd7) {
        if (restartInterval === 0) throw invalidInput('JPEG restart marker has no restart interval')
        if (!tolerant && value !== 0xd0 + (restart & 7)) {
          throw invalidInput(`Expected JPEG restart marker ${restart & 7}`)
        }
        restart += 1
        if (restart > maximumRestarts) {
          throw limitExceeded(`JPEG restart index exceeds ${maximumRestarts} entries`)
        }
        const point = { marker: value, mcu: restart * restartInterval, offset: markerPosition }
        if (point.mcu <= targetMcu) {
          restartPoint = point
        } else if (targetMcu !== Number.MAX_SAFE_INTEGER) {
          return {
            endOffset: markerPosition,
            restartCount: restart,
            ...(restartPoint ? { restart: restartPoint } : {}),
          }
        }
      } else if (value === 0xd9) {
        return {
          endOffset: markerPosition,
          restartCount: restart,
          ...(restartPoint ? { restart: restartPoint } : {}),
        }
      } else {
        throw invalidInput(`Baseline JPEG contains unsupported marker ff${value.toString(16)}`)
      }
    }
    position += data.byteLength
  }
  throw truncatedInput('JPEG end marker is missing')
}
