import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../errors.ts'
import type { ImageLimits } from '../limits.ts'
import { atOnce } from '../turns.ts'
import type { HtDecoder } from './jpeg2000-ht.ts'
import {
  be16,
  be32,
  type CodingStyle,
  checkHtMarker,
  parseCodingStyle,
  parseQuantization,
  parseRoiShift,
  parseSizeMarker,
  type Quantization,
  type SizeMarker,
} from './jpeg2000-metadata.ts'
import type { Jpeg2000Subband } from './jpeg2000-tier1.ts'

const maximumPackets = 4_194_304
const maximumCodeBlocks = 4_194_304
const maximumResolutions = 2_097_152

/** What the headers of all tiles so far ask for. */
interface Counter {
  blocks: number
  packets: number
  resolutions: number
}

export interface CodeBlockChunk {
  readonly start: number
  readonly end: number
  readonly codingPasses: number
}

/** The code blocks of one band in one precinct. Made when a packet first has data for it. */
interface PrecinctState {
  /** The first block and the size of the grid, in code blocks. */
  readonly minX: number
  readonly minY: number
  readonly columns: number
  readonly rows: number
  /** A grid of one block needs no trees. */
  readonly inclusion?: InclusionTree
  readonly zeroPlanes?: ValueTree
  /** Row by row. A block exists from the packet that first includes it. */
  readonly blocks: (CodeBlock | undefined)[]
}

interface CodeBlock {
  readonly clippedX0: number
  readonly clippedY0: number
  readonly clippedX1: number
  readonly clippedY1: number
  lblock: number
  readonly zeroBitPlanes: number
  chunks: CodeBlockChunk[]
}

export interface Subband {
  readonly type: Jpeg2000Subband
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
  readonly blockWidth: number
  readonly blockHeight: number
  /** Only the blocks that a packet includes. */
  blocks: CodeBlock[] | undefined
  /** Before the first inclusion, keep just the lower bound of the root. */
  precincts: Map<number, PrecinctState | number> | undefined
}

interface Resolution {
  readonly level: number
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
  readonly precinctWidth: number
  readonly precinctHeight: number
  readonly precinctColumns: number
  readonly precinctRows: number
  /** None when the resolution has no pixels. */
  readonly bands: readonly Subband[]
}

interface TileComponent {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
  readonly style: CodingStyle
  readonly quantization: Quantization
  readonly roiShift: number
  resolutions: readonly Resolution[]
}

export interface Tile {
  readonly index: number
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
  readonly components: readonly TileComponent[]
  readonly style: CodingStyle
  packets: readonly Packet[]
  nextPacket: number
  nextPart: number
  partCount?: number
}

interface Packet {
  readonly layer: number
  readonly resolution: number
  readonly component: number
  readonly precinct: number
  readonly positionX: number
  readonly positionY: number
  readonly source: Resolution
}

/** The decoder for HTJ2K blocks. Files that can hold them pass it, so the others stay small. */
export type HtBlocks = new (codestream: Uint8Array) => HtDecoder

export interface ParsedCodestream {
  readonly size: SizeMarker
  readonly tiles: readonly Tile[]
  readonly resolutionLevels: number
  readonly endOffset: number
  readonly Ht?: HtBlocks
}

const tileBounds = (
  size: SizeMarker,
  index: number,
): { x0: number; y0: number; x1: number; y1: number } => {
  const columns = Math.ceil((size.xSize - size.tileXOrigin) / size.tileWidth)
  const rows = Math.ceil((size.ySize - size.tileYOrigin) / size.tileHeight)
  if (index < 0 || index >= columns * rows)
    throw invalidInput(`JPEG 2000 tile index ${index} is invalid`)
  const column = index % columns
  const row = Math.floor(index / columns)
  return {
    x0: Math.max(size.xOrigin, size.tileXOrigin + column * size.tileWidth),
    y0: Math.max(size.yOrigin, size.tileYOrigin + row * size.tileHeight),
    x1: Math.min(size.xSize, size.tileXOrigin + (column + 1) * size.tileWidth),
    y1: Math.min(size.ySize, size.tileYOrigin + (row + 1) * size.tileHeight),
  }
}

const buildSubband = (
  type: Jpeg2000Subband,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  blockWidth: number,
  blockHeight: number,
  counter: Counter,
): Subband => {
  if (x1 > x0 && y1 > y0)
    counter.blocks +=
      (Math.ceil(x1 / blockWidth) - Math.floor(x0 / blockWidth)) *
      (Math.ceil(y1 / blockHeight) - Math.floor(y0 / blockHeight))
  if (counter.blocks > maximumCodeBlocks)
    throw limitExceeded('JPEG 2000 code-block count exceeds limit')
  return { type, x0, y0, x1, y1, blockWidth, blockHeight, blocks: undefined, precincts: undefined }
}

/** The grid of code blocks of a band in one precinct, or nothing when the band has none there. */
const gridOf = (
  band: Subband,
  { level, x0, y0, precinctWidth, precinctHeight, precinctColumns }: Resolution,
  index: number,
): Pick<PrecinctState, 'minX' | 'minY' | 'columns' | 'rows'> | undefined => {
  // The precinct lattice starts at the image origin. Only the packet
  // indices restart at a tile boundary, which can bisect a precinct.
  const width = level ? precinctWidth / 2 : precinctWidth
  const height = level ? precinctHeight / 2 : precinctHeight
  const x = (Math.floor(x0 / precinctWidth) + (index % precinctColumns)) * width
  const y = (Math.floor(y0 / precinctHeight) + Math.floor(index / precinctColumns)) * height
  const left = Math.max(band.x0, x)
  const top = Math.max(band.y0, y)
  const right = Math.min(band.x1, x + width)
  const bottom = Math.min(band.y1, y + height)
  if (left >= right || top >= bottom) return
  const minX = Math.floor(left / band.blockWidth)
  const minY = Math.floor(top / band.blockHeight)
  return {
    minX,
    minY,
    columns: Math.ceil(right / band.blockWidth) - minX,
    rows: Math.ceil(bottom / band.blockHeight) - minY,
  }
}

const buildResolutions = (
  component: Omit<TileComponent, 'resolutions'>,
  counter: Counter,
): readonly Resolution[] => {
  const levels = component.style.decompositionLevels
  const resolutions: Resolution[] = []
  counter.resolutions += levels + 1
  if (counter.resolutions > maximumResolutions)
    throw limitExceeded('JPEG 2000 has too many tiles, components and wavelet levels')
  for (let level = 0; level <= levels; level += 1) {
    const scale = 2 ** (levels - level)
    const x0 = Math.ceil(component.x0 / scale)
    const y0 = Math.ceil(component.y0 / scale)
    const x1 = Math.ceil(component.x1 / scale)
    const y1 = Math.ceil(component.y1 / scale)
    const precinct = component.style.precincts[level]
    if (!precinct) throw invalidInput('JPEG 2000 precinct size is missing')
    const precinctWidth = 2 ** precinct.x
    const precinctHeight = 2 ** precinct.y
    const precinctColumns =
      x1 > x0 ? Math.ceil(x1 / precinctWidth) - Math.floor(x0 / precinctWidth) : 0
    const precinctRows =
      y1 > y0 ? Math.ceil(y1 / precinctHeight) - Math.floor(y0 / precinctHeight) : 0
    const blockWidthExponent = Math.min(
      component.style.codeBlockWidthExponent,
      precinct.x - (level > 0 ? 1 : 0),
    )
    const blockHeightExponent = Math.min(
      component.style.codeBlockHeightExponent,
      precinct.y - (level > 0 ? 1 : 0),
    )
    if (blockWidthExponent < 0 || blockHeightExponent < 0) {
      throw invalidInput('JPEG 2000 code-block exponent is incompatible with precinct size')
    }
    const blockWidth = 2 ** blockWidthExponent
    const blockHeight = 2 ** blockHeightExponent
    const bands: Subband[] = []
    if (precinctColumns * precinctRows === 0) {
      // Small tiles can have many levels without any pixels.
    } else if (level === 0) {
      bands.push(buildSubband('LL', x0, y0, x1, y1, blockWidth, blockHeight, counter))
    } else {
      const bandScale = 2 ** (levels - level + 1)
      bands.push(
        buildSubband(
          'HL',
          Math.ceil(component.x0 / bandScale - 0.5),
          Math.ceil(component.y0 / bandScale),
          Math.ceil(component.x1 / bandScale - 0.5),
          Math.ceil(component.y1 / bandScale),
          blockWidth,
          blockHeight,
          counter,
        ),
        buildSubband(
          'LH',
          Math.ceil(component.x0 / bandScale),
          Math.ceil(component.y0 / bandScale - 0.5),
          Math.ceil(component.x1 / bandScale),
          Math.ceil(component.y1 / bandScale - 0.5),
          blockWidth,
          blockHeight,
          counter,
        ),
        buildSubband(
          'HH',
          Math.ceil(component.x0 / bandScale - 0.5),
          Math.ceil(component.y0 / bandScale - 0.5),
          Math.ceil(component.x1 / bandScale - 0.5),
          Math.ceil(component.y1 / bandScale - 0.5),
          blockWidth,
          blockHeight,
          counter,
        ),
      )
    }
    resolutions.push({
      level,
      x0,
      y0,
      x1,
      y1,
      precinctWidth,
      precinctHeight,
      precinctColumns,
      precinctRows,
      bands,
    })
  }
  return resolutions
}

const comparePackets =
  (progression: number) =>
  (left: Packet, right: Packet): number => {
    const compare = (a: number, b: number): number => a - b
    if (progression === 0) {
      return (
        compare(left.layer, right.layer) ||
        compare(left.resolution, right.resolution) ||
        compare(left.component, right.component) ||
        compare(left.positionY, right.positionY) ||
        compare(left.positionX, right.positionX)
      )
    }
    if (progression === 1) {
      return (
        compare(left.resolution, right.resolution) ||
        compare(left.layer, right.layer) ||
        compare(left.component, right.component) ||
        compare(left.positionY, right.positionY) ||
        compare(left.positionX, right.positionX)
      )
    }
    if (progression === 2) {
      return (
        compare(left.resolution, right.resolution) ||
        compare(left.positionY, right.positionY) ||
        compare(left.positionX, right.positionX) ||
        compare(left.component, right.component) ||
        compare(left.layer, right.layer)
      )
    }
    if (progression === 3) {
      return (
        compare(left.positionY, right.positionY) ||
        compare(left.positionX, right.positionX) ||
        compare(left.component, right.component) ||
        compare(left.resolution, right.resolution) ||
        compare(left.layer, right.layer)
      )
    }
    return (
      compare(left.component, right.component) ||
      compare(left.positionY, right.positionY) ||
      compare(left.positionX, right.positionX) ||
      compare(left.resolution, right.resolution) ||
      compare(left.layer, right.layer)
    )
  }

const buildPackets = (
  tile: Tile,
  size: SizeMarker,
  counter: Counter,
  bytes: number,
): readonly Packet[] => {
  let count = 0
  for (const { resolutions, style } of tile.components)
    for (const { precinctColumns, precinctRows } of resolutions)
      count += precinctColumns * precinctRows * style.layers
  counter.packets += count
  if (counter.packets > maximumPackets) throw limitExceeded('JPEG 2000 packet count exceeds limit')
  // An empty packet is one byte. Check this before anything is made for each packet.
  if (counter.packets > bytes)
    throw truncatedInput(
      `JPEG 2000 tile ${tile.index} needs ${count} packets, and the data has ${bytes} bytes. The file is cut off or its header is damaged`,
    )
  const packets: Packet[] = []
  for (let componentIndex = 0; componentIndex < tile.components.length; componentIndex += 1) {
    const component = tile.components[componentIndex]
    const sampling = size.components[componentIndex]
    if (!component || !sampling) throw invalidInput('JPEG 2000 tile component is missing')
    const levels = component.style.decompositionLevels
    for (const source of component.resolutions) {
      const scale = 2 ** (levels - source.level)
      const firstPrecinctX = Math.floor(source.x0 / source.precinctWidth)
      const firstPrecinctY = Math.floor(source.y0 / source.precinctHeight)
      for (let precinctY = 0; precinctY < source.precinctRows; precinctY += 1) {
        for (let precinctX = 0; precinctX < source.precinctColumns; precinctX += 1) {
          const precinct = precinctY * source.precinctColumns + precinctX
          const positionX =
            (firstPrecinctX + precinctX) * source.precinctWidth * scale * sampling.xSampling
          const positionY =
            (firstPrecinctY + precinctY) * source.precinctHeight * scale * sampling.ySampling
          for (let layer = 0; layer < component.style.layers; layer += 1)
            packets.push({
              layer,
              resolution: source.level,
              component: componentIndex,
              precinct,
              positionX,
              positionY,
              source,
            })
        }
      }
    }
  }
  packets.sort(comparePackets(tile.style.progression))
  return packets
}

const createTile = (options: {
  readonly index: number
  readonly size: SizeMarker
  readonly defaultStyle: CodingStyle
  readonly componentStyles: ReadonlyMap<number, CodingStyle>
  readonly defaultQuantization: Quantization
  readonly componentRoiShifts: ReadonlyMap<number, number>
  readonly componentQuantizations: ReadonlyMap<number, Quantization>
  readonly counter: Counter
  readonly bytes: number
}): Tile => {
  const bounds = tileBounds(options.size, options.index)
  const components: TileComponent[] = []
  for (let index = 0; index < options.size.components.length; index += 1) {
    const specification = options.size.components[index]
    if (!specification) throw invalidInput('JPEG 2000 component specification is missing')
    const style = options.componentStyles.get(index) ?? options.defaultStyle
    const quantization = options.componentQuantizations.get(index) ?? options.defaultQuantization
    const roiShift = options.componentRoiShifts.get(index) ?? 0
    // OpenJPEG, OpenJPH and FFmpeg refuse these files, so nothing could confirm the pixels.
    if (style.ht && roiShift)
      throw unsupportedOperation(
        'This HTJ2K file stores a region of interest at higher quality, which is not supported. Export it without one',
      )
    const component: TileComponent = {
      x0: Math.ceil(bounds.x0 / specification.xSampling),
      y0: Math.ceil(bounds.y0 / specification.ySampling),
      x1: Math.ceil(bounds.x1 / specification.xSampling),
      y1: Math.ceil(bounds.y1 / specification.ySampling),
      style,
      quantization,
      roiShift,
      resolutions: [],
    }
    component.resolutions = buildResolutions(component, options.counter)
    components.push(component)
  }
  const tile: Tile = {
    index: options.index,
    ...bounds,
    components,
    style: options.defaultStyle,
    packets: [],
    nextPacket: 0,
    nextPart: 0,
  }
  tile.packets = buildPackets(tile, options.size, options.counter, options.bytes)
  return tile
}

interface TreeLevel {
  readonly width: number
  readonly values: Uint16Array
  cursor: number
}

// The high bit marks a known value. Siblings inherit the minimum of their parent.
const included = 0x8000
const maximumZeroPlanes = 255

class ValueTree {
  readonly #levels: TreeLevel[] = []
  #level = 0
  value = 0

  constructor(width: number, height: number) {
    while (true) {
      this.#levels.push({ width, values: new Uint16Array(width * height), cursor: 0 })
      if (width === 1 && height === 1) break
      width = Math.ceil(width / 2)
      height = Math.ceil(height / 2)
    }
  }

  reset(x: number, y: number): void {
    let value = 0
    let found = this.#levels.length
    for (let levelIndex = 0; levelIndex < this.#levels.length; levelIndex += 1) {
      const level = this.#levels[levelIndex]
      if (!level) throw invalidInput('JPEG 2000 tag tree level is missing')
      const cursor = y * level.width + x
      level.cursor = cursor
      const stored = level.values[cursor] ?? 0
      if (stored !== 0) {
        value = stored - 1
        found = levelIndex
        break
      }
      x >>>= 1
      y >>>= 1
    }
    this.#level = Math.max(0, found - 1)
    const level = this.#levels[this.#level]
    if (!level) throw invalidInput('JPEG 2000 tag tree is empty')
    level.values[level.cursor] = value + 1
    this.value = value
  }

  increment(): void {
    const level = this.#levels[this.#level]
    if (!level) throw invalidInput('JPEG 2000 tag tree state is invalid')
    const value = (level.values[level.cursor] ?? 1) + 1
    if (value > maximumZeroPlanes) throw invalidInput('JPEG 2000 has too many zero bit planes')
    level.values[level.cursor] = value
    this.value = value - 1
  }

  descend(): boolean {
    const level = this.#levels[this.#level]
    if (!level) throw invalidInput('JPEG 2000 tag tree state is invalid')
    const value = level.values[level.cursor] ?? 1
    this.#level -= 1
    if (this.#level < 0) {
      this.value = value - 1
      return false
    }
    const next = this.#levels[this.#level]
    if (!next) throw invalidInput('JPEG 2000 tag tree state is invalid')
    next.values[next.cursor] = value
    return true
  }
}

// T.800 B.10. An empty packet sends no tag bits. The next nonempty
// packet codes every missing threshold, starting at the last lower bound.
function firstInclusion(bits: PacketBitReader, low: number, layer: number): number {
  while (low <= layer && bits.read(1) === 0) low++
  return low
}

/** Which blocks are in a layer. A node with `included` has been in one, for all layers after it. */
class InclusionTree {
  readonly #levels: TreeLevel[] = []
  #level = 0

  /** The first bit of a precinct is about all of its blocks, so the caller has already read it. */
  constructor(width: number, height: number, initial: number) {
    while (true) {
      const top = width === 1 && height === 1
      const values = new Uint16Array(width * height).fill(top ? included + initial : initial)
      this.#levels.push({ width, values, cursor: 0 })
      if (top) break
      width = Math.ceil(width / 2)
      height = Math.ceil(height / 2)
    }
  }

  /** Returns how many nodes are still open for this block, or -1 when the layer leaves it out. */
  reset(x: number, y: number, threshold: number): number {
    for (let levelIndex = 0; levelIndex < this.#levels.length; levelIndex += 1) {
      const level = this.#levels[levelIndex]
      if (!level) throw invalidInput('JPEG 2000 inclusion tree level is missing')
      const cursor = y * level.width + x
      level.cursor = cursor
      const stored = level.values[cursor] ?? 0
      if (stored >= included) {
        const child = this.#levels[levelIndex - 1]
        if (child)
          child.values[child.cursor] = Math.max(child.values[child.cursor] ?? 0, stored - included)
        this.#level = levelIndex - 1
        return levelIndex
      }
      if (stored > threshold) {
        this.#level = levelIndex
        return -1
      }
      x >>>= 1
      y >>>= 1
    }
    throw invalidInput('JPEG 2000 inclusion tree state is invalid')
  }

  /** The number of blocks from this column or row to the end of the node that was left out. */
  span(position: number): number {
    const size = 2 ** this.#level
    return size - (position % size)
  }

  read(bits: PacketBitReader, layer: number): boolean {
    const level = this.#levels[this.#level]
    if (!level) throw invalidInput('JPEG 2000 inclusion tree state is invalid')
    const value = firstInclusion(bits, level.values[level.cursor] ?? 0, layer)
    if (value > layer) {
      level.values[level.cursor] = value
      return false
    }
    level.values[level.cursor] = included + value
    this.#level -= 1
    const next = this.#levels[this.#level]
    if (next) next.values[next.cursor] = value
    return true
  }
}

class PacketBitReader {
  readonly #data: Uint8Array
  readonly #end: number
  #position: number
  #buffer = 0
  #bits = 0
  #stuffed = false

  constructor(data: Uint8Array, start: number, end: number) {
    this.#data = data
    this.#position = start
    this.#end = end
  }

  get position(): number {
    return this.#position
  }

  read(count: number): number {
    if (count < 0 || count > 31) throw invalidInput('JPEG 2000 packet bit count is invalid')
    while (this.#bits < count) {
      const value = this.#data[this.#position]
      if (value === undefined || this.#position >= this.#end) {
        throw truncatedInput('JPEG 2000 packet header exceeds its tile-part')
      }
      this.#position += 1
      if (this.#stuffed) {
        if ((value & 0x80) !== 0) throw invalidInput('JPEG 2000 packet stuffing bit is not zero')
        this.#buffer = this.#buffer * 128 + value
        this.#bits += 7
      } else {
        this.#buffer = this.#buffer * 256 + value
        this.#bits += 8
      }
      this.#stuffed = value === 0xff
      if (this.#bits > 48) throw invalidInput('JPEG 2000 packet bit buffer overflow')
    }
    this.#bits -= count
    const divisor = 2 ** this.#bits
    const value = Math.floor(this.#buffer / divisor) % 2 ** count
    this.#buffer %= divisor
    return value
  }

  align(): void {
    // T.800 B.10.1 requires the zero stuffing bit even when 0xff
    // finishes the header. Consume the padding via the checked reader.
    if (this.#stuffed) this.read(this.#bits + 7)
    this.#buffer = 0
    this.#bits = 0
    this.#stuffed = false
  }

  skip(bytes: number): void {
    if (this.#bits !== 0) throw invalidInput('JPEG 2000 packet reader is not byte aligned')
    if (this.#position + bytes > this.#end)
      throw truncatedInput('JPEG 2000 packet marker is truncated')
    this.#position += bytes
  }

  byte(offset = 0): number | undefined {
    return this.#data[this.#position + offset]
  }
}

const codingPassCount = (bits: PacketBitReader): number => {
  if (bits.read(1) === 0) return 1
  if (bits.read(1) === 0) return 2
  const short = bits.read(2)
  if (short < 3) return short + 3
  const medium = bits.read(5)
  if (medium < 31) return medium + 6
  return bits.read(7) + 37
}

const floorLog2 = (value: number): number => {
  if (value < 1) throw invalidInput('JPEG 2000 logarithm input is invalid')
  return Math.floor(Math.log2(value))
}

interface Contribution {
  readonly block: CodeBlock
  readonly length: number
  readonly codingPasses: number
}

/** Read which blocks of a precinct a packet holds, and how many passes and bytes of each. */
const readBlocks = (
  bits: PacketBitReader,
  band: Subband,
  packet: Packet,
  ht: boolean,
  lastLayer: boolean,
  contributions: Contribution[],
): void => {
  const { layer, precinct } = packet
  let state = band.precincts?.get(precinct)
  if (state === undefined || typeof state === 'number') {
    const grid = gridOf(band, packet.source, precinct)
    if (!grid) return
    const root = firstInclusion(bits, state ?? 0, layer)
    if (root > layer) {
      if (lastLayer) return
      band.precincts ??= new Map()
      band.precincts.set(precinct, root)
      return
    }
    const { columns, rows } = grid
    state = {
      ...grid,
      ...(columns * rows > 1
        ? {
            inclusion: new InclusionTree(columns, rows, root),
            zeroPlanes: new ValueTree(columns, rows),
          }
        : {}),
      blocks: new Array<CodeBlock | undefined>(columns * rows),
    }
    band.precincts ??= new Map()
    band.precincts.set(precinct, state)
  }
  const { minX, minY, columns, rows, inclusion, zeroPlanes, blocks } = state
  // One bit can leave out many blocks. Go to the next row and column that no such bit covers.
  let nextRow = 0
  for (let y = 0; y < rows; y = nextRow) {
    nextRow = rows
    for (let x = 0; x < columns; x += 1) {
      let block = blocks[y * columns + x]
      if (block) {
        nextRow = y + 1
        if (bits.read(1) === 0) continue
      } else {
        let open = inclusion?.reset(x, y, layer) ?? 0
        while (inclusion && open > 0) {
          open = inclusion.read(bits, layer) ? open - 1 : -1
        }
        if (inclusion && open < 0) {
          nextRow = Math.min(nextRow, y + inclusion.span(y))
          x += inclusion.span(x) - 1
          continue
        }
        nextRow = y + 1
        zeroPlanes?.reset(x, y)
        let zeroBitPlanes = 0
        if (zeroPlanes) {
          while (true) {
            if (bits.read(1) === 0) zeroPlanes.increment()
            else if (!zeroPlanes.descend()) break
          }
          zeroBitPlanes = zeroPlanes.value
        } else {
          while (bits.read(1) === 0)
            if (++zeroBitPlanes >= maximumZeroPlanes)
              throw invalidInput('JPEG 2000 has too many zero bit planes')
        }
        const blockX = (minX + x) * band.blockWidth
        const blockY = (minY + y) * band.blockHeight
        block = {
          clippedX0: Math.max(band.x0, blockX),
          clippedY0: Math.max(band.y0, blockY),
          clippedX1: Math.min(band.x1, blockX + band.blockWidth),
          clippedY1: Math.min(band.y1, blockY + band.blockHeight),
          lblock: 3,
          zeroBitPlanes,
          chunks: [],
        }
        blocks[y * columns + x] = block
        band.blocks ??= []
        band.blocks.push(block)
      }
      const passes = codingPassCount(bits)
      while (bits.read(1) === 1) {
        block.lblock += 1
        if (block.lblock > 31) throw limitExceeded('JPEG 2000 Lblock exceeds safe packet length')
      }
      if (ht) {
        let prior = 0
        for (const chunk of block.chunks) prior += chunk.codingPasses
        if (prior + passes > 94)
          throw invalidInput('HTJ2K pass count exceeds the coefficient precision')
        // Finish any refinement segment begun in an earlier layer.
        let remaining = passes
        if (prior % 3) {
          const count = Math.min(3 - (prior % 3), remaining)
          const length = bits.read(block.lblock + floorLog2(count))
          contributions.push({ block, length, codingPasses: count })
          remaining -= count
        }
        if (!remaining) continue
        // OpenJPEG and OpenJPH refuse these blocks too, so nothing confirms the pixels.
        if (prior)
          throw unsupportedOperation(
            'This HTJ2K file refines a code block with a second cleanup pass, which is not supported. Export it with one quality layer',
          )
        // Leading placeholder sets share the cleanup length field.
        const cleanup = remaining - ((remaining - 1) % 3)
        const length = bits.read(block.lblock + floorLog2(cleanup))
        if (length < 2)
          throw invalidInput(
            `HTJ2K cleanup needs at least two bytes, and this one has ${length}. Export the original picture again or ask for a new copy`,
          )
        contributions.push({ block, length, codingPasses: cleanup })
        if (remaining > cleanup) {
          const refinement = remaining - cleanup
          const length = bits.read(block.lblock + floorLog2(refinement))
          contributions.push({ block, length, codingPasses: refinement })
        }
        continue
      }
      const lengthBits = block.lblock + floorLog2(passes)
      const length = bits.read(lengthBits)
      // A later MQ pass can use bytes already included in an earlier layer.
      if (!length && !block.chunks.length)
        throw invalidInput('JPEG 2000 code-block contribution is empty')
      contributions.push({ block, length, codingPasses: passes })
    }
  }
}

function* parsePacketData(
  data: Uint8Array,
  start: number,
  end: number,
  tile: Tile,
  lengths: Uint8Array[],
): Generator<undefined, number> {
  const bits = new PacketBitReader(data, start, end)
  let plt = lengths.shift()
  let lengthIndex = 0
  let expectedEnd = start
  while (tile.nextPacket < tile.packets.length && bits.position < end) {
    if (plt) {
      if (bits.position !== expectedEnd) throw invalidInput('JPEG 2000 PLT length mismatch')
      let length = 0
      for (let i = 0; ; i++) {
        const byte = plt[lengthIndex++]
        if (byte === undefined || i >= 5) throw invalidInput('Invalid JPEG 2000 PLT entry')
        length = length * 128 + (byte & 127)
        if (byte < 128) break
      }
      // Every marker ends with a complete length.
      if (lengthIndex === plt.length && lengths.length) {
        plt = lengths.shift()
        lengthIndex = 0
      }
      expectedEnd += length
      if (!length || expectedEnd > end) throw invalidInput('Invalid JPEG 2000 PLT length')
    }
    bits.align()
    if (tile.style.sop) {
      if (bits.byte() !== 0xff || bits.byte(1) !== 0x91) {
        throw invalidInput('JPEG 2000 SOP marker is missing')
      }
      if (bits.byte(2) !== 0 || bits.byte(3) !== 4) {
        throw invalidInput('JPEG 2000 SOP marker length is invalid')
      }
      bits.skip(6)
    }
    const packet = tile.packets[tile.nextPacket]
    if (!packet) throw invalidInput('JPEG 2000 packet sequence is invalid')
    tile.nextPacket += 1
    if (tile.nextPacket % 1024 === 0) yield
    const present = bits.read(1)
    // An empty packet still ends with EPH when the marker is enabled.
    if (!present && !tile.style.eph) continue
    const contributions: Contribution[] = []
    const style = tile.components[packet.component]?.style
    const lastLayer = packet.layer + 1 === style?.layers
    if (present)
      for (const band of packet.source.bands)
        readBlocks(bits, band, packet, style?.ht === true, lastLayer, contributions)
    bits.align()
    if (tile.style.eph) {
      if (bits.byte() !== 0xff || bits.byte(1) !== 0x92) {
        throw invalidInput('JPEG 2000 EPH marker is missing')
      }
      bits.skip(2)
    }
    for (const contribution of contributions) {
      const chunkStart = bits.position
      const chunkEnd = chunkStart + contribution.length
      if (chunkEnd > end) throw truncatedInput('JPEG 2000 code-block data exceeds tile-part')
      const { block, codingPasses } = contribution
      const chunk = { start: chunkStart, end: chunkEnd, codingPasses }
      // Most blocks have one chunk. The first `push` would reserve room for 17.
      if (block.chunks.length) block.chunks.push(chunk)
      else block.chunks = [chunk]
      bits.skip(contribution.length)
    }
  }
  if (plt && (lengthIndex !== plt.length || bits.position !== expectedEnd))
    throw invalidInput('JPEG 2000 PLT length or count mismatch')
  return bits.position
}

const segmentPayload = (
  data: Uint8Array,
  markerStart: number,
  limit: number,
): { payload: Uint8Array; end: number } => {
  if (markerStart + 4 > limit) throw truncatedInput('JPEG 2000 marker segment is truncated')
  const length = be16(data, markerStart + 2, 'JPEG 2000 marker length')
  if (length < 2) throw invalidInput('JPEG 2000 marker length is invalid')
  const end = markerStart + 2 + length
  if (end > limit) throw truncatedInput('JPEG 2000 marker segment exceeds its containing extent')
  return { payload: data.subarray(markerStart + 4, end), end }
}

/** Read all headers and packets in short steps, for `inTurns`. */
export function* codestreamSteps(
  data: Uint8Array,
  limits: ImageLimits,
  options: {
    readonly allowTrailingBytes?: boolean
    // Only for an indexed JP2 tile with the original main header and a checked EOC.
    readonly isolatedTileIndex?: number
    // Error message for a tile with irreversible or quantized coding, thrown before its packets.
    readonly requireReversible?: string
    // Called with the SIZ marker before any tile is read, so a container can reject a mismatch.
    readonly checkSize?: (size: SizeMarker) => void
    readonly Ht?: HtBlocks
  } = {},
): Generator<undefined, ParsedCodestream> {
  if (data.byteLength < 6 || be16(data, 0) !== 0xff4f) {
    throw invalidInput('JPEG 2000 SOC marker is missing')
  }
  let position = 2
  let size: SizeMarker | undefined
  let defaultStyle: CodingStyle | undefined
  let defaultQuantization: Quantization | undefined
  const componentRoiShifts = new Map<number, number>()
  const componentStyles = new Map<number, CodingStyle>()
  const componentQuantizations = new Map<number, Quantization>()
  const tiles = new Map<number, Tile>()
  const counter = { blocks: 0, packets: 0, resolutions: 0 }
  let hasCap = false
  let sawEnd = false

  while (position + 2 <= data.byteLength) {
    const marker = be16(data, position, 'JPEG 2000 marker')
    if (marker === 0xffd9) {
      position += 2
      sawEnd = true
      break
    }
    if (marker === 0xff51) {
      if (size) throw invalidInput('JPEG 2000 contains duplicate SIZ markers')
      const segment = segmentPayload(data, position, data.byteLength)
      size = parseSizeMarker(segment.payload, limits)
      options.checkSize?.(size)
      position = segment.end
      continue
    }
    if (marker === 0xff52) {
      if (!size) throw invalidInput('JPEG 2000 COD precedes SIZ')
      if (defaultStyle) throw invalidInput('JPEG 2000 contains duplicate main COD markers')
      const segment = segmentPayload(data, position, data.byteLength)
      defaultStyle = parseCodingStyle(
        segment.payload,
        false,
        size.components.length < 257 ? 1 : 2,
        undefined,
      ).style
      position = segment.end
      continue
    }
    if (marker === 0xff53) {
      if (!size || !defaultStyle) throw invalidInput('JPEG 2000 COC precedes SIZ or COD')
      const segment = segmentPayload(data, position, data.byteLength)
      const parsed = parseCodingStyle(
        segment.payload,
        true,
        size.components.length < 257 ? 1 : 2,
        defaultStyle,
      )
      if (parsed.component === undefined || parsed.component >= size.components.length) {
        throw invalidInput('JPEG 2000 COC component index is invalid')
      }
      if (componentStyles.has(parsed.component))
        throw invalidInput('JPEG 2000 duplicate main COC marker')
      componentStyles.set(parsed.component, parsed.style)
      position = segment.end
      continue
    }
    if (marker === 0xff5c) {
      if (defaultQuantization) throw invalidInput('JPEG 2000 contains duplicate main QCD markers')
      const segment = segmentPayload(data, position, data.byteLength)
      defaultQuantization = parseQuantization(segment.payload, 0).quantization
      position = segment.end
      continue
    }
    if (marker === 0xff5d) {
      if (!size) throw invalidInput('JPEG 2000 QCC precedes SIZ')
      const segment = segmentPayload(data, position, data.byteLength)
      const parsed = parseQuantization(segment.payload, size.components.length < 257 ? 1 : 2)
      if (parsed.component === undefined || parsed.component >= size.components.length) {
        throw invalidInput('JPEG 2000 QCC component index is invalid')
      }
      if (componentQuantizations.has(parsed.component)) {
        throw invalidInput('JPEG 2000 duplicate main QCC marker')
      }
      componentQuantizations.set(parsed.component, parsed.quantization)
      position = segment.end
      continue
    }
    if (marker === 0xff5e) {
      if (!size) throw invalidInput('JPEG 2000 RGN precedes SIZ')
      const segment = segmentPayload(data, position, data.byteLength)
      const parsed = parseRoiShift(segment.payload, size.components.length < 257 ? 1 : 2)
      if (parsed.component >= size.components.length) {
        throw invalidInput('JPEG 2000 RGN component index is invalid')
      }
      if (componentRoiShifts.has(parsed.component)) {
        throw invalidInput('JPEG 2000 duplicate main RGN marker')
      }
      componentRoiShifts.set(parsed.component, parsed.shift)
      position = segment.end
      continue
    }
    if (marker === 0xff90) {
      if (!size || !defaultStyle || !defaultQuantization) {
        throw invalidInput('JPEG 2000 tile-part precedes required main-header markers')
      }
      const segment = segmentPayload(data, position, data.byteLength)
      if (segment.payload.byteLength !== 8)
        throw invalidInput('JPEG 2000 SOT marker length is invalid')
      const tileIndex = be16(segment.payload, 0, 'JPEG 2000 tile index')
      if (options.isolatedTileIndex !== undefined && tileIndex !== options.isolatedTileIndex)
        throw invalidInput('JPEG 2000 tile index changed during reading')
      const tilePartLength = be32(segment.payload, 2, 'JPEG 2000 tile-part length')
      const partIndex = segment.payload[6]
      const partCount = segment.payload[7]
      if (partIndex === undefined || partCount === undefined) {
        throw truncatedInput('JPEG 2000 tile-part index is truncated')
      }
      // Some Adobe files have one part more than they declare.
      const declared = partCount || tiles.get(tileIndex)?.partCount
      if (declared !== undefined && partIndex > declared) {
        throw invalidInput('JPEG 2000 tile-part index exceeds its declared count')
      }
      if (tilePartLength === 0) {
        throw unsupportedOperation('JPEG 2000 open-ended tile-parts are unsupported')
      }
      const tileEnd = position + tilePartLength
      if (tileEnd > data.byteLength || tileEnd <= segment.end) {
        throw truncatedInput('JPEG 2000 tile-part extent is invalid')
      }
      let tileStyle = defaultStyle
      let tileQuantization = defaultQuantization
      const tileComponentStyles = new Map(componentStyles)
      const tileComponentRoiShifts = new Map(componentRoiShifts)
      const tileComponentQuantizations = new Map(componentQuantizations)
      let headerPosition = segment.end
      let sawData = false
      const plt: Uint8Array[] = []
      const existingTile = tiles.get(tileIndex)
      if (partIndex !== (existingTile?.nextPart ?? 0)) {
        throw invalidInput(`JPEG 2000 tile ${tileIndex} part ${partIndex} is out of order`)
      }
      if (
        existingTile?.partCount !== undefined &&
        partCount !== 0 &&
        existingTile.partCount !== partCount
      ) {
        throw invalidInput(`JPEG 2000 tile ${tileIndex} changes its tile-part count`)
      }
      while (headerPosition + 2 <= tileEnd) {
        const tileMarker = be16(data, headerPosition, 'JPEG 2000 tile marker')
        if (tileMarker === 0xff93) {
          headerPosition += 2
          sawData = true
          break
        }
        const tileSegment = segmentPayload(data, headerPosition, tileEnd)
        if (partIndex > 0 && tileMarker !== 0xff58 && tileMarker !== 0xff64) {
          throw unsupportedOperation(
            `JPEG 2000 later tile-part marker 0x${tileMarker.toString(16)} is unsupported`,
          )
        }
        if (tileMarker === 0xff52) {
          tileStyle = parseCodingStyle(
            tileSegment.payload,
            false,
            size.components.length < 257 ? 1 : 2,
            undefined,
          ).style
        } else if (tileMarker === 0xff53) {
          const parsed = parseCodingStyle(
            tileSegment.payload,
            true,
            size.components.length < 257 ? 1 : 2,
            tileStyle,
          )
          if (parsed.component === undefined || parsed.component >= size.components.length) {
            throw invalidInput('JPEG 2000 tile COC component index is invalid')
          }
          tileComponentStyles.set(parsed.component, parsed.style)
        } else if (tileMarker === 0xff5c) {
          tileQuantization = parseQuantization(tileSegment.payload, 0).quantization
        } else if (tileMarker === 0xff5d) {
          const parsed = parseQuantization(
            tileSegment.payload,
            size.components.length < 257 ? 1 : 2,
          )
          if (parsed.component === undefined || parsed.component >= size.components.length) {
            throw invalidInput('JPEG 2000 tile QCC component index is invalid')
          }
          tileComponentQuantizations.set(parsed.component, parsed.quantization)
        } else if (tileMarker === 0xff5e) {
          const parsed = parseRoiShift(tileSegment.payload, size.components.length < 257 ? 1 : 2)
          if (parsed.component >= size.components.length) {
            throw invalidInput('JPEG 2000 tile RGN component index is invalid')
          }
          tileComponentRoiShifts.set(parsed.component, parsed.shift)
        } else if (tileMarker === 0xff64) {
          // COM is bounded opaque metadata and does not alter reconstruction.
        } else if (tileMarker === 0xff58) {
          // A long list of packet lengths is split over numbered markers.
          if (tileSegment.payload[0] !== plt.length)
            throw unsupportedOperation('JPEG 2000 PLT markers are not in order')
          if (tileSegment.payload.length < 2) throw invalidInput('Empty JPEG 2000 PLT')
          plt.push(tileSegment.payload.subarray(1))
        } else {
          throw unsupportedOperation(
            `JPEG 2000 tile marker 0x${tileMarker.toString(16)} is unsupported`,
          )
        }
        headerPosition = tileSegment.end
      }
      if (!sawData) throw invalidInput('JPEG 2000 SOD marker is missing')
      // Later tile-parts cannot change coding, so check each tile once before building it.
      if (existingTile === undefined && options.requireReversible !== undefined) {
        for (let component = 0; component < size.components.length; component += 1) {
          const style = tileComponentStyles.get(component) ?? tileStyle
          const quantization = tileComponentQuantizations.get(component) ?? tileQuantization
          if (!style.reversible || quantization.style !== 0) {
            throw unsupportedOperation(options.requireReversible)
          }
        }
      }
      const tile =
        existingTile ??
        createTile({
          index: tileIndex,
          size,
          defaultStyle: tileStyle,
          componentStyles: tileComponentStyles,
          defaultQuantization: tileQuantization,
          componentQuantizations: tileComponentQuantizations,
          componentRoiShifts: tileComponentRoiShifts,
          counter,
          bytes: data.byteLength,
        })
      if (partCount !== 0) tile.partCount = partCount
      if (!hasCap && (size.capabilities & 0x4000 || tile.components.some((c) => c.style.ht)))
        throw invalidInput('HTJ2K requires a Part 15 CAP marker')
      if (plt.length && (tile.style.sop || tile.style.eph))
        throw unsupportedOperation('JPEG 2000 PLT with SOP or EPH is unsupported')
      yield
      const consumed = yield* parsePacketData(data, headerPosition, tileEnd, tile, plt)
      if (consumed !== tileEnd) {
        throw invalidInput(`JPEG 2000 tile ${tileIndex} has unconsumed packet data`)
      }
      tile.nextPart += 1
      tiles.set(tileIndex, tile)
      position = tileEnd
      continue
    }
    if (marker === 0xff50 || marker === 0xff59) {
      const segment = segmentPayload(data, position, data.byteLength)
      checkHtMarker(marker, segment.payload)
      if (marker === 0xff50) {
        if (hasCap) throw invalidInput('Duplicate JPEG 2000 CAP marker')
        hasCap = true
      }
      position = segment.end
      continue
    }
    // A comment, the lengths of tiles and packets, and where the components sit on the grid. The pixels
    // do not depend on them.
    if (marker === 0xff64 || marker === 0xff55 || marker === 0xff57 || marker === 0xff63) {
      position = segmentPayload(data, position, data.byteLength).end
      continue
    }
    if (marker === 0xff5f || marker === 0xff60 || marker === 0xff61) {
      throw unsupportedOperation(`JPEG 2000 marker 0x${marker.toString(16)} is not implemented`)
    }
    throw unsupportedOperation(`JPEG 2000 marker 0x${marker.toString(16)} is unsupported`)
  }
  if (!sawEnd) throw truncatedInput('JPEG 2000 EOC marker is missing')
  if (options.allowTrailingBytes !== true && position !== data.byteLength) {
    throw invalidInput('JPEG 2000 data follows EOC')
  }
  if (!size || !defaultStyle || !defaultQuantization) {
    throw invalidInput('JPEG 2000 main header is incomplete')
  }
  const expectedTiles =
    Math.ceil((size.xSize - size.tileXOrigin) / size.tileWidth) *
    Math.ceil((size.ySize - size.tileYOrigin) / size.tileHeight)
  if (options.isolatedTileIndex !== undefined) {
    if (tiles.size !== 1 || !tiles.has(options.isolatedTileIndex))
      throw invalidInput('Missing indexed JPEG 2000 tile')
  } else if (tiles.size !== expectedTiles) {
    throw invalidInput(`JPEG 2000 contains ${tiles.size} of ${expectedTiles} required tiles`)
  }
  for (const tile of tiles.values()) {
    if (tile.partCount !== undefined && tile.nextPart < tile.partCount) {
      throw truncatedInput(
        `JPEG 2000 tile ${tile.index} contains ${tile.nextPart} of ${tile.partCount} tile-parts`,
      )
    }
    if (tile.nextPacket !== tile.packets.length) {
      throw truncatedInput(
        `JPEG 2000 tile ${tile.index} contains ${tile.nextPacket} of ${tile.packets.length} packets`,
      )
    }
    // Decoding needs only the blocks.
    tile.packets = []
    for (const { resolutions } of tile.components)
      for (const { bands } of resolutions) for (const band of bands) band.precincts = undefined
  }
  return {
    size,
    tiles: [...tiles.values()].sort((left, right) => left.index - right.index),
    resolutionLevels:
      1 +
      [...tiles.values()].reduce(
        (most, { components }) =>
          components.reduce((n, { style }) => Math.max(n, style.decompositionLevels), most),
        0,
      ),
    endOffset: position,
    ...(options.Ht ? { Ht: options.Ht } : {}),
  }
}

export const parseCodestream = (...input: Parameters<typeof codestreamSteps>): ParsedCodestream =>
  atOnce(codestreamSteps(...input))
