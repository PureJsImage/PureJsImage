import { throwIfAborted } from '../abort.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { PixelBlock } from '../pixel.ts'
import { atOnce, inTurns, Turns } from '../turns.ts'
import type { HtDecoder } from './jpeg2000-ht.ts'
import type {
  ComponentSpec,
  Jp2DisplayLayout,
  Jp2Header,
  Jp2PaletteColumn,
  Quantization,
  QuantStep,
} from './jpeg2000-metadata.ts'
import type { ParsedCodestream, Subband, Tile } from './jpeg2000-packets.ts'
import { decodeJpeg2000CodeBlock, type Jpeg2000Subband } from './jpeg2000-tier1.ts'
import { inverseJpeg2000Wavelet, type Jpeg2000ResolutionCoefficients } from './jpeg2000-wavelet.ts'

const blockRows = 32

interface ReconstructedComponent {
  readonly x0: number
  readonly y0: number
  readonly width: number
  readonly height: number
  readonly scale: number
  readonly values: Float32Array
}

const gainLog2 = (band: Jpeg2000Subband): number => (band === 'HH' ? 2 : band === 'LL' ? 0 : 1)

export const quantStep = (
  quantization: Quantization,
  sequentialIndex: number,
  resolutionLevel: number,
): QuantStep => {
  if (quantization.style === 1) {
    const derived = quantization.steps[0]
    if (!derived) throw invalidInput('JPEG 2000 derived quantization step is missing')
    return {
      exponent: derived.exponent + (resolutionLevel > 0 ? 1 - resolutionLevel : 0),
      mantissa: derived.mantissa,
    }
  }
  const step = quantization.steps[sequentialIndex]
  if (!step) throw invalidInput('JPEG 2000 quantization step table is too short')
  return step
}

/** What is found while blocks are decoded. */
export interface Jpeg2000Findings {
  /** A block lost bits of its samples. */
  shortened: boolean
}

/** One step for each code block. */
function* decodeBand(
  codestream: Uint8Array,
  target: Float32Array,
  levelWidth: number,
  levelX0: number,
  levelY0: number,
  band: Subband,
  delta: number,
  magnitudeBits: number,
  reversible: boolean,
  resetContexts: boolean,
  roiShift: number,
  segmentationSymbols: boolean,
  verticalCausal: boolean,
  ht: HtDecoder | undefined,
  findings: Jpeg2000Findings | undefined,
): Generator<undefined, void> {
  const bandWidth = band.x1 - band.x0
  const horizontalHigh = band.type === 'HL' || band.type === 'HH' ? 1 - (levelX0 & 1) : levelX0 & 1
  const verticalHigh =
    (band.type === 'LH' || band.type === 'HH' ? 1 - (levelY0 & 1) : levelY0 & 1) * levelWidth
  for (const block of band.blocks ?? []) {
    if (block.chunks.length === 0) continue
    yield
    if (ht) {
      const width = block.clippedX1 - block.clippedX0
      const height = block.clippedY1 - block.clippedY0
      const plane = ht.decode(
        block.chunks,
        width,
        height,
        // A one-bit LL band can have a zero exponent and one guard bit.
        Math.max(1, magnitudeBits),
        block.zeroBitPlanes,
        verticalCausal,
      )
      const scale = 2 ** plane
      const roiScale = 2 ** roiShift
      const bias = reversible && !plane ? 0 : 0.5
      const stride = band.type === 'LL' ? 1 : 2
      const base =
        (block.clippedX0 - band.x0 + (block.clippedY0 - band.y0) * levelWidth) * stride +
        (stride === 1 ? 0 : horizontalHigh + verticalHigh)
      let pos = 0
      for (let y = 0; y < height; y++) {
        let out = base + y * levelWidth * stride
        for (let x = 0; x < width; x++, out += stride) {
          const m = ht.samples[pos++] ?? 0
          if (!m) continue
          const midpoint = ht.onlyPropagation && Math.abs(m) > 1 ? 0 : bias
          let value = (m > 0 ? m + midpoint : m - midpoint) * scale
          if (roiShift && Math.abs(value) >= roiScale) value /= roiScale
          target[out] = value * delta
        }
      }
      continue
    }
    let byteLength = 0
    let codingPasses = 0
    for (const chunk of block.chunks) {
      byteLength += chunk.end - chunk.start
      codingPasses += chunk.codingPasses
    }
    const encoded = new Uint8Array(byteLength)
    let write = 0
    for (const chunk of block.chunks) {
      const bytes = codestream.subarray(chunk.start, chunk.end)
      encoded.set(bytes, write)
      write += bytes.byteLength
    }
    const blockWidth = block.clippedX1 - block.clippedX0
    const blockHeight = block.clippedY1 - block.clippedY0
    const decoded = decodeJpeg2000CodeBlock({
      data: encoded,
      width: blockWidth,
      height: blockHeight,
      band: band.type,
      zeroBitPlanes: block.zeroBitPlanes,
      codingPasses,
      resetContexts,
      segmentationSymbols,
      verticalCausal,
      // One such block is enough.
      ...(findings && !findings.shortened
        ? { completePasses: 3 * (magnitudeBits - block.zeroBitPlanes) - 2 }
        : {}),
    })
    if (findings && decoded.shortened) findings.shortened = true
    let bandOffset = block.clippedX0 - band.x0 + (block.clippedY0 - band.y0) * bandWidth
    let coefficient = 0
    for (let y = 0; y < blockHeight; y += 1) {
      const bandRow = Math.floor(bandOffset / bandWidth)
      const interleaveOffset =
        2 * bandRow * (levelWidth - bandWidth) + horizontalHigh + verticalHigh
      for (let x = 0; x < blockWidth; x += 1) {
        const magnitude = decoded.magnitude[coefficient] ?? 0
        if (magnitude !== 0) {
          const planes = decoded.decodedBitPlanes[coefficient] ?? 0
          // Even a reversible wavelet can have missing low bits in a truncated quality layer.
          let coefficientMagnitude =
            (magnitude + (reversible && planes >= magnitudeBits ? 0 : 0.5)) *
            2 ** (magnitudeBits - planes)
          if (roiShift > 0 && coefficientMagnitude >= 2 ** roiShift) {
            coefficientMagnitude /= 2 ** roiShift
          }
          const signed =
            (decoded.negative[coefficient] === 1 ? -coefficientMagnitude : coefficientMagnitude) *
            delta
          const targetOffset = band.type === 'LL' ? bandOffset : interleaveOffset + bandOffset * 2
          if (targetOffset < 0 || targetOffset >= target.length) {
            throw invalidInput(
              `JPEG 2000 ${band.type} coefficient ${targetOffset} maps outside ${target.length} values`,
            )
          }
          target[targetOffset] = signed
        }
        bandOffset += 1
        coefficient += 1
      }
      bandOffset += bandWidth - blockWidth
    }
  }
}

function* reconstructComponent(
  codestream: Uint8Array,
  tile: Tile,
  componentIndex: number,
  specification: ComponentSpec,
  scaleDenominator: number,
  Ht: ParsedCodestream['Ht'],
  findings: Jpeg2000Findings | undefined,
): Generator<undefined, ReconstructedComponent> {
  const component = tile.components[componentIndex]
  if (!component) throw invalidInput('JPEG 2000 tile component is missing')
  const requestedReduction = Math.log2(scaleDenominator)
  const selectedLevel = Math.max(0, component.style.decompositionLevels - requestedReduction)
  const componentScale = 2 ** (component.style.decompositionLevels - selectedLevel)
  const levels: Jpeg2000ResolutionCoefficients[] = []
  if (component.style.ht && !Ht)
    throw unsupportedOperation(
      'HTJ2K tiles are read from JP2, JPH, raw stream and DICOM files, and not inside this kind of file.',
    )
  // A file can have many small tiles without any data. They need no decoder.
  const ht =
    component.style.ht &&
    Ht &&
    component.resolutions.some(({ bands }) => bands.some(({ blocks }) => blocks))
      ? new Ht(codestream)
      : undefined
  for (const resolution of component.resolutions) {
    let sequentialStep = Math.max(0, 3 * resolution.level - 2)
    const width = resolution.x1 - resolution.x0
    const height = resolution.y1 - resolution.y0
    if (resolution.level > selectedLevel) break
    const values = new Float32Array(width * height)
    for (const band of resolution.bands) {
      const step = quantStep(component.quantization, sequentialStep, resolution.level)
      sequentialStep += 1
      const delta = component.style.reversible
        ? 1
        : 2 ** (specification.precision + gainLog2(band.type) - step.exponent) *
          (1 + step.mantissa / 2048)
      const magnitudeBits = component.quantization.guardBits + step.exponent - 1
      const codedMagnitudeBits = magnitudeBits + component.roiShift
      if (magnitudeBits < 0 || codedMagnitudeBits > 31) {
        throw unsupportedOperation(
          `JPEG 2000 coefficient magnitude ${codedMagnitudeBits} is unsupported`,
        )
      }
      yield* decodeBand(
        codestream,
        values,
        width,
        resolution.x0,
        resolution.y0,
        band,
        delta,
        codedMagnitudeBits,
        component.style.reversible,
        component.style.resetContexts,
        component.roiShift,
        component.style.segmentationSymbols,
        component.style.verticalCausal,
        ht,
        findings,
      )
    }
    levels.push({ x0: resolution.x0, y0: resolution.y0, width, height, values })
  }
  yield
  const reconstructed = inverseJpeg2000Wavelet(levels, component.style.reversible)
  return {
    x0: reconstructed.x0,
    y0: reconstructed.y0,
    width: reconstructed.width,
    height: reconstructed.height,
    scale: componentScale,
    values: reconstructed.values,
  }
}

export const roundHalfAwayFromZero = (value: number): number =>
  value < 0 ? -Math.round(-value) : Math.round(value)

const ycbcrTables = (() => {
  const redFromCr = new Int16Array(256)
  const greenFromCb = new Int32Array(256)
  const greenFromCr = new Int32Array(256)
  const blueFromCb = new Int16Array(256)
  for (let value = 0; value < 256; value += 1) {
    const chroma = value - 128
    redFromCr[value] = roundHalfAwayFromZero(1.402 * chroma)
    greenFromCb[value] = roundHalfAwayFromZero(65_536 * (0.5 - 0.34414 * chroma))
    greenFromCr[value] = roundHalfAwayFromZero(65_536 * -0.71414 * chroma)
    blueFromCb[value] = roundHalfAwayFromZero(1.772 * chroma)
  }
  return Object.freeze({ redFromCr, greenFromCb, greenFromCr, blueFromCb })
})()

const clampTo = (white: number, value: number): number =>
  Math.max(0, Math.min(white, Math.round(value)))

export const nativeGraySample = (value: number, { precision, signed }: ComponentSpec): number => {
  const half = 2 ** (precision - 1)
  const minimum = signed ? -half : 0
  const sample = roundHalfAwayFromZero(signed ? value : value + half)
  return Math.max(minimum, Math.min(minimum + 2 * half - 1, sample))
}

const normalizedSample = (value: number, specification: ComponentSpec, white: number): number => {
  // Both signed and level-shifted unsigned coefficients are centered on zero.
  const shifted = value + 2 ** (specification.precision - 1)
  const maximum = 2 ** specification.precision - 1
  return clampTo(white, (shifted * white) / maximum)
}

export const componentValueAt = (
  component: ReconstructedComponent,
  specification: ComponentSpec,
  referenceX: number,
  referenceY: number,
): number => {
  const x = Math.floor(referenceX / (specification.xSampling * component.scale)) - component.x0
  const y = Math.floor(referenceY / (specification.ySampling * component.scale)) - component.y0
  const clampedX = Math.max(0, Math.min(component.width - 1, x))
  const clampedY = Math.max(0, Math.min(component.height - 1, y))
  return component.values[clampedY * component.width + clampedX] ?? 0
}

const paletteSample = (value: number, column: Jp2PaletteColumn, white: number): number => {
  const shifted = column.signed ? value + 2 ** (column.bitDepth - 1) : value
  return clampTo(white, (shifted * white) / (2 ** column.bitDepth - 1))
}

const channelSampleAt = (
  container: Jp2Header,
  parsed: ParsedCodestream,
  components: readonly ReconstructedComponent[],
  channel: number,
  referenceX: number,
  referenceY: number,
  white: number,
  native = false,
): number => {
  const mapping = container.channelMappings[channel]
  if (!mapping) throw invalidInput(`JP2 channel mapping ${channel} is missing`)
  const component = components[mapping.component]
  const specification = parsed.size.components[mapping.component]
  if (!component || !specification) throw invalidInput('JP2 mapped component is missing')
  const value = componentValueAt(component, specification, referenceX, referenceY)
  if (mapping.paletteColumn === undefined)
    return native
      ? nativeGraySample(value, specification)
      : normalizedSample(value, specification, white)
  const palette = container.palette
  const column = palette?.columns[mapping.paletteColumn]
  if (!palette || !column) throw invalidInput('JP2 mapped palette column is missing')
  const rawIndex = specification.signed
    ? Math.round(value)
    : Math.round(value + 2 ** (specification.precision - 1))
  const index = Math.max(0, Math.min(palette.entries - 1, rawIndex))
  const entry = column.values[index] ?? 0
  return native ? entry : paletteSample(entry, column, white)
}

interface ReconstructedTile {
  readonly tile: Tile
  readonly components: readonly ReconstructedComponent[]
}

/** Decode one tile. Run it with `inTurns` where a caller can cancel. */
export function* tileSteps(
  codestream: Uint8Array,
  parsed: ParsedCodestream,
  tile: Tile,
  scaleDenominator: number,
  findings?: Jpeg2000Findings,
): Generator<undefined, ReconstructedTile> {
  const components: ReconstructedComponent[] = []
  for (const [index, specification] of parsed.size.components.entries())
    components.push(
      yield* reconstructComponent(
        codestream,
        tile,
        index,
        specification,
        scaleDenominator,
        parsed.Ht,
        findings,
      ),
    )
  if (tile.style.transformComponents) {
    const first = parsed.size.components[0]
    if (!first || components.length < 3) {
      throw invalidInput('JPEG 2000 multiple-component transform requires three components')
    }
    for (let index = 0; index < 3; index += 1) {
      const specification = parsed.size.components[index]
      if (
        !specification ||
        specification.precision !== first.precision ||
        specification.xSampling !== 1 ||
        specification.ySampling !== 1 ||
        components[index]?.scale !== components[0]?.scale
      ) {
        throw unsupportedOperation(
          'JPEG 2000 transformed components must share precision, sampling, and resolution',
        )
      }
    }
  }
  return { tile, components }
}

export const reconstructTile = (
  codestream: Uint8Array,
  parsed: ParsedCodestream,
  tile: Tile,
  scaleDenominator: number,
  findings?: Jpeg2000Findings,
): ReconstructedTile => atOnce(tileSteps(codestream, parsed, tile, scaleDenominator, findings))

const transformedColorAt = (
  parsed: ParsedCodestream,
  rendered: ReconstructedTile,
  referenceX: number,
  referenceY: number,
  white: number,
): readonly [number, number, number] => {
  const first = rendered.components[0]
  const second = rendered.components[1]
  const third = rendered.components[2]
  const specification = parsed.size.components[0]
  const secondSpec = parsed.size.components[1]
  const thirdSpec = parsed.size.components[2]
  if (!first || !second || !third || !specification || !secondSpec || !thirdSpec) {
    throw invalidInput('JPEG 2000 transformed color components are missing')
  }
  const y = componentValueAt(first, specification, referenceX, referenceY)
  const u = componentValueAt(second, secondSpec, referenceX, referenceY)
  const v = componentValueAt(third, thirdSpec, referenceX, referenceY)
  const offset = 2 ** (specification.precision - 1)
  const maximum = 2 ** specification.precision - 1
  if (rendered.tile.style.reversible) {
    const green = y + offset - Math.floor((u + v) / 4)
    return [
      ((green + v) * white) / maximum,
      (green * white) / maximum,
      ((green + u) * white) / maximum,
    ]
  }
  const luminance = y + offset
  return [
    ((luminance + 1.402 * v) * white) / maximum,
    ((luminance - 0.34413 * u - 0.71414 * v) * white) / maximum,
    ((luminance + 1.772 * u) * white) / maximum,
  ]
}

const writeRenderedPixel = (
  output: Uint8Array,
  target: number,
  container: Jp2Header,
  parsed: ParsedCodestream,
  layout: Jp2DisplayLayout,
  rendered: ReconstructedTile,
  referenceX: number,
  referenceY: number,
): void => {
  const { white } = layout
  if (layout.outputChannels === 1) {
    const gray = channelSampleAt(
      container,
      parsed,
      rendered.components,
      layout.colorChannels[0] ?? 0,
      referenceX,
      referenceY,
      white,
      !!layout.nativeGrayBytes,
    )
    if (layout.nativeGrayBytes === 2 || white === 65535) output[target++] = gray >> 8
    output[target] = gray
    return
  }
  let red: number
  let green: number
  let blue: number
  if (container.colorSpace === 'gray') {
    red = channelSampleAt(
      container,
      parsed,
      rendered.components,
      layout.colorChannels[0] ?? 0,
      referenceX,
      referenceY,
      white,
    )
    green = red
    blue = red
  } else if (rendered.tile.style.transformComponents) {
    const mappings = layout.colorChannels.map((channel) => container.channelMappings[channel])
    if (
      mappings.some(
        (mapping, index) =>
          !mapping || mapping.paletteColumn !== undefined || mapping.component !== index,
      )
    ) {
      throw unsupportedOperation('JP2 transformed color channels use an unsupported mapping')
    }
    ;[red, green, blue] = transformedColorAt(parsed, rendered, referenceX, referenceY, white)
  } else {
    const first = channelSampleAt(
      container,
      parsed,
      rendered.components,
      layout.colorChannels[0] ?? 0,
      referenceX,
      referenceY,
      white,
    )
    const second = channelSampleAt(
      container,
      parsed,
      rendered.components,
      layout.colorChannels[1] ?? 1,
      referenceX,
      referenceY,
      white,
    )
    const third = channelSampleAt(
      container,
      parsed,
      rendered.components,
      layout.colorChannels[2] ?? 2,
      referenceX,
      referenceY,
      white,
    )
    if (container.colorSpace === 'sycc' && white === 65535) {
      const u = second - (layout.centerCb ?? 32768)
      const v = third - (layout.centerCr ?? 32768)
      red = first + 1.402 * v
      green = first - 0.344136 * u - 0.714136 * v
      blue = first + 1.772 * u
    } else if (container.colorSpace === 'sycc' && rendered.tile.style.ht) {
      // OpenJPEG truncates each chroma correction before adding luminance.
      const u = second - 128
      const v = third - 128
      red = first + Math.trunc(1.402 * v)
      green = first + Math.trunc(-0.344 * u - 0.714 * v)
      blue = first + Math.trunc(1.772 * u)
    } else if (container.colorSpace === 'sycc') {
      red = first + (ycbcrTables.redFromCr[third] ?? 0)
      green =
        first +
        (((ycbcrTables.greenFromCb[second] ?? 0) + (ycbcrTables.greenFromCr[third] ?? 0)) >> 16)
      blue = first + (ycbcrTables.blueFromCb[second] ?? 0)
    } else {
      red = first
      green = second
      blue = third
    }
  }
  let alpha: number = white
  if (layout.alphaChannel !== undefined) {
    alpha = channelSampleAt(
      container,
      parsed,
      rendered.components,
      layout.alphaChannel,
      referenceX,
      referenceY,
      white,
    )
    if (layout.premultiplied && alpha > 0 && alpha < white) {
      red = (red * white) / alpha
      green = (green * white) / alpha
      blue = (blue * white) / alpha
    } else if (layout.premultiplied && alpha === 0) {
      red = 0
      green = 0
      blue = 0
    }
  }
  red = clampTo(white, red)
  green = clampTo(white, green)
  blue = clampTo(white, blue)
  if (white === 65535) {
    output[target++] = red >> 8
    output[target++] = red
    output[target++] = green >> 8
    output[target++] = green
    output[target++] = blue >> 8
    output[target++] = blue
    if (layout.outputChannels === 3) return
    output[target++] = alpha >> 8
    output[target] = alpha
    return
  }
  output[target] = red
  output[target + 1] = green
  output[target + 2] = blue
  if (layout.outputChannels === 4) output[target + 3] = alpha
}

/**
 * The planes of a tile whose pixels need no palette, alpha or YCbCr step and have one sample each.
 * Most files are like this, and their rows need no decision for each pixel.
 */
const plainPlanes = (
  parsed: ParsedCodestream,
  container: Jp2Header,
  layout: Jp2DisplayLayout,
  { tile, components }: ReconstructedTile,
  scaleDenominator: number,
): { readonly values: Float32Array; readonly precision: number }[] | undefined => {
  const { outputChannels, colorChannels } = layout
  if (layout.white !== 255 || layout.nativeGrayBytes || layout.alphaChannel !== undefined) return
  if (outputChannels !== 1 && (outputChannels !== 3 || container.colorSpace === 'sycc')) return
  if (outputChannels === 3 && container.colorSpace === 'gray') return
  const x0 = Math.ceil(tile.x0 / scaleDenominator)
  const y0 = Math.ceil(tile.y0 / scaleDenominator)
  const width = Math.ceil(tile.x1 / scaleDenominator) - x0
  const height = Math.ceil(tile.y1 / scaleDenominator) - y0
  const planes = []
  for (let index = 0; index < outputChannels; index += 1) {
    const mapping = container.channelMappings[colorChannels[index] ?? index]
    if (!mapping || mapping.paletteColumn !== undefined) return
    if (outputChannels === 3 && tile.style.transformComponents && mapping.component !== index)
      return
    const plane = components[mapping.component]
    const specification = parsed.size.components[mapping.component]
    if (
      !plane ||
      !specification ||
      specification.xSampling !== 1 ||
      specification.ySampling !== 1 ||
      plane.scale !== scaleDenominator ||
      plane.x0 !== x0 ||
      plane.y0 !== y0 ||
      plane.width !== width ||
      plane.height !== height
    )
      return
    planes.push({ values: plane.values, precision: specification.precision })
  }
  return planes
}

// The clamped view limits each rounded sample to 0 through 255.
const writePlane = (
  output: Uint8ClampedArray,
  target: number,
  channels: number,
  { values, precision }: { readonly values: Float32Array; readonly precision: number },
  from: number,
  count: number,
): void => {
  const offset = 2 ** (precision - 1)
  const maximum = 2 ** precision - 1
  for (let x = from; x < from + count; x += 1, target += channels)
    output[target] = Math.round(((Number(values[x]) + offset) * 255) / maximum)
}

const writeTransformedColors = (
  output: Uint8ClampedArray,
  target: number,
  first: Float32Array,
  second: Float32Array,
  third: Float32Array,
  precision: number,
  reversible: boolean,
  from: number,
  count: number,
): void => {
  const offset = 2 ** (precision - 1)
  const maximum = 2 ** precision - 1
  const end = from + count
  if (reversible) {
    for (let x = from; x < end; x += 1, target += 3) {
      const u = Number(second[x])
      const v = Number(third[x])
      const green = Number(first[x]) + offset - Math.floor((u + v) / 4)
      output[target] = Math.round(((green + v) * 255) / maximum)
      output[target + 1] = Math.round((green * 255) / maximum)
      output[target + 2] = Math.round(((green + u) * 255) / maximum)
    }
    return
  }
  for (let x = from; x < end; x += 1, target += 3) {
    const luminance = Number(first[x]) + offset
    const u = Number(second[x])
    const v = Number(third[x])
    output[target] = Math.round(((luminance + 1.402 * v) * 255) / maximum)
    output[target + 1] = Math.round(((luminance - 0.34413 * u - 0.71414 * v) * 255) / maximum)
    output[target + 2] = Math.round(((luminance + 1.772 * u) * 255) / maximum)
  }
}

export const reconstructPixelBlocks = async function* (
  codestream: Uint8Array,
  parsed: ParsedCodestream,
  container: Jp2Header,
  region: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  },
  scaleDenominator: 1 | 2 | 4 | 8,
  layout: Jp2DisplayLayout,
  signal?: AbortSignal,
): AsyncGenerator<PixelBlock> {
  const pixelBytes =
    layout.nativeGrayBytes ?? layout.outputChannels * (layout.white === 65535 ? 2 : 1)
  // Wavelet samples lie on the reference grid. Round each boundary before
  // subtracting the reduced origin, including at the last partial tile.
  const left = Math.ceil(parsed.size.xOrigin / scaleDenominator)
  const top = Math.ceil(parsed.size.yOrigin / scaleDenominator)
  const regionEndX = region.x + region.width
  const regionEndY = region.y + region.height
  const turns = new Turns(signal)
  let tileIndex = 0
  while (tileIndex < parsed.tiles.length) {
    throwIfAborted(signal)
    const firstTile = parsed.tiles[tileIndex]
    if (!firstTile) throw invalidInput('JPEG 2000 tile row is missing')
    const rowY0 = firstTile.y0
    const rowY1 = firstTile.y1
    const rowTiles: Tile[] = []
    while (tileIndex < parsed.tiles.length) {
      const tile = parsed.tiles[tileIndex]
      if (!tile || tile.y0 !== rowY0 || tile.y1 !== rowY1) break
      rowTiles.push(tile)
      tileIndex += 1
    }
    const outputRowY0 = Math.ceil(rowY0 / scaleDenominator) - top
    const outputRowY1 = Math.ceil(rowY1 / scaleDenominator) - top
    const rowStart = Math.max(region.y, outputRowY0)
    const rowEnd = Math.min(regionEndY, outputRowY1)
    if (rowStart >= rowEnd) continue
    const renderedTiles = await inTurns(
      (function* () {
        const result = []
        for (const tile of rowTiles) {
          const x0 = Math.ceil(tile.x0 / scaleDenominator) - left
          const x1 = Math.ceil(tile.x1 / scaleDenominator) - left
          if (x0 >= regionEndX || x1 <= region.x) continue
          yield
          const rendered = yield* tileSteps(codestream, parsed, tile, scaleDenominator)
          const plain = plainPlanes(parsed, container, layout, rendered, scaleDenominator)
          result.push({ rendered, plain })
        }
        return result
      })(),
      turns,
    )
    for (let outputY = rowStart; outputY < rowEnd; outputY += blockRows) {
      if (turns.due) await turns.next()
      throwIfAborted(signal)
      const rows = Math.min(blockRows, rowEnd - outputY)
      const stride = region.width * pixelBytes
      const data = new Uint8Array(stride * rows)
      const clamped = new Uint8ClampedArray(data.buffer)
      for (const { rendered, plain } of renderedTiles) {
        const tileX0 = Math.ceil(rendered.tile.x0 / scaleDenominator) - left
        const tileX1 = Math.ceil(rendered.tile.x1 / scaleDenominator) - left
        const outputX0 = Math.max(region.x, tileX0)
        const outputX1 = Math.min(regionEndX, tileX1)
        for (let localY = 0; localY < rows; localY += 1) {
          const scaledY = outputY + localY
          if (plain) {
            const [first, second, third] = plain
            const { reversible, transformComponents } = rendered.tile.style
            const from = (scaledY - outputRowY0) * (tileX1 - tileX0) + outputX0 - tileX0
            const target = localY * stride + (outputX0 - region.x) * pixelBytes
            const count = outputX1 - outputX0
            if (transformComponents && first && second && third)
              writeTransformedColors(
                clamped,
                target,
                first.values,
                second.values,
                third.values,
                first.precision,
                reversible,
                from,
                count,
              )
            else
              for (const [channel, plane] of plain.entries())
                writePlane(clamped, target + channel, pixelBytes, plane, from, count)
            continue
          }
          const referenceY = (top + scaledY) * scaleDenominator
          for (let scaledX = outputX0; scaledX < outputX1; scaledX += 1) {
            const referenceX = (left + scaledX) * scaleDenominator
            const target = localY * stride + (scaledX - region.x) * pixelBytes
            writeRenderedPixel(
              data,
              target,
              container,
              parsed,
              layout,
              rendered,
              referenceX,
              referenceY,
            )
          }
        }
      }
      yield {
        x: 0,
        y: outputY - region.y,
        width: region.width,
        height: rows,
        stride,
        format: layout.format,
        data,
      }
    }
  }
}
