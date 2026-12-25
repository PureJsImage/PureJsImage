import { invalidInput, unsupportedOperation } from '../errors.ts'
import {
  type ImageLimitOptions,
  resolveLimits,
  validateImageDimensions,
  validateInputSize,
} from '../limits.ts'
import {
  componentValueAt,
  nativeGraySample,
  quantStep,
  reconstructTile,
} from './jpeg2000-decode.ts'
import type { SizeMarker } from './jpeg2000-metadata.ts'
import { type HtBlocks, type ParsedCodestream, parseCodestream } from './jpeg2000-packets.ts'

export interface Jpeg2000LosslessQualification {
  readonly reversibleTransform: boolean
  readonly unquantized: boolean
  readonly bitPreserving: boolean
}

const expectedJpeg2000CodingPasses = (magnitudeBits: number, zeroBitPlanes: number): number => {
  const remaining = magnitudeBits - zeroBitPlanes
  if (remaining <= 0) return 0
  return 1 + 3 * (remaining - 1)
}

export const qualifyJpeg2000Codestream = (
  parsed: ParsedCodestream,
): Jpeg2000LosslessQualification => {
  let reversibleTransform = true
  let unquantized = true
  let completeCodingPasses = true
  for (const tile of parsed.tiles) {
    for (const component of tile.components) {
      if (!component.style.reversible) reversibleTransform = false
      if (component.quantization.style !== 0) unquantized = false
      for (const resolution of component.resolutions) {
        let sequentialStep = Math.max(0, 3 * resolution.level - 2)
        for (const band of resolution.bands) {
          const step = quantStep(component.quantization, sequentialStep, resolution.level)
          sequentialStep += 1
          const magnitudeBits = component.quantization.guardBits + step.exponent - 1
          const codedMagnitudeBits = magnitudeBits + component.roiShift
          for (const block of band.blocks ?? []) {
            let codingPasses = 0
            for (const chunk of block.chunks) codingPasses += chunk.codingPasses
            const required = expectedJpeg2000CodingPasses(codedMagnitudeBits, block.zeroBitPlanes)
            // The first chunk of an HT block ends with its cleanup.
            const coded = component.style.ht ? (block.chunks[0]?.codingPasses ?? 0) : codingPasses
            if (coded < required) completeCodingPasses = false
          }
        }
      }
    }
  }
  return {
    reversibleTransform,
    unquantized,
    bitPreserving: reversibleTransform && unquantized && completeCodingPasses,
  }
}

export interface Jpeg2000NativeFrame {
  readonly width: number
  readonly height: number
  readonly precision: number
  readonly signed: boolean
  readonly reversibleTransform: boolean
  readonly unquantized: boolean
  readonly bitPreserving: boolean
  /** Bits of the samples were cut off. Only known when `findShortened` is set. */
  readonly shortened: boolean
  /** Interleaved when there are three components. */
  readonly samplesLittleEndian: Uint8Array
  readonly consumedBytes: number
}

export interface Jpeg2000GrayLayout {
  readonly width: number
  readonly height: number
  readonly precision: number
  readonly signed: boolean
  readonly message: string
}

const checkLayout = (size: SizeMarker, layout: Jpeg2000GrayLayout): void => {
  const component = size.components[0]
  if (
    size.components.length !== 1 ||
    size.xSize - size.xOrigin !== layout.width ||
    size.ySize - size.yOrigin !== layout.height ||
    component?.precision !== layout.precision ||
    component.signed !== layout.signed
  )
    throw invalidInput(layout.message)
}

export type Jpeg2000NativeOptions = Readonly<
  ImageLimitOptions & {
    readonly allowTrailingBytes?: boolean
    /** Look for bits that are missing in a codestream without quantization. */
    readonly findShortened?: boolean
    /**
     * Error message for codestreams without complete reversible unquantized coding. When set,
     * the check runs before packets are parsed or tiles are reconstructed.
     */
    readonly requireBitPreserving?: string
    /**
     * Size and sample type that the container declares. A codestream that disagrees fails
     * with `message` at its SIZ marker, before any tile is read.
     */
    readonly requireLayout?: Jpeg2000GrayLayout
    readonly requireHt?: 'ht' | 'rpcl'
    readonly Ht?: HtBlocks
  }
>

interface FramePart {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
  readonly size: SizeMarker
}

/** Undo the component transform of three unsigned components, before their level shift. */
const writeColor = (
  { components, tile }: ReturnType<typeof reconstructTile>,
  { x0, y0, x1, y1, size }: FramePart,
  output: Uint8Array,
): void => {
  const [first, second, third] = components
  const [one, two, three] = size.components
  if (!first || !second || !third || !one || !two || !three)
    throw invalidInput('JPEG 2000 reconstructed color component is missing')
  const { transformComponents, reversible } = tile.style
  const wide = one.precision > 8
  const step = wide ? 6 : 3
  for (let y = y0; y < y1; y++) {
    let at = ((y - size.yOrigin) * (size.xSize - size.xOrigin) + (x0 - size.xOrigin)) * step
    for (let x = x0; x < x1; x++, at += step) {
      const a = componentValueAt(first, one, x, y)
      const b = componentValueAt(second, two, x, y)
      const c = componentValueAt(third, three, x, y)
      let red = a
      let green = b
      let blue = c
      if (transformComponents && reversible) {
        green = a - Math.floor((b + c) / 4)
        red = green + c
        blue = green + b
      } else if (transformComponents) {
        red = a + 1.402 * c
        green = a - 0.344136 * b - 0.714136 * c
        blue = a + 1.772 * b
      }
      red = nativeGraySample(red, one)
      green = nativeGraySample(green, one)
      blue = nativeGraySample(blue, one)
      if (!wide) {
        output[at] = red
        output[at + 1] = green
        output[at + 2] = blue
        continue
      }
      output[at] = red & 0xff
      output[at + 1] = red >> 8
      output[at + 2] = green & 0xff
      output[at + 3] = green >> 8
      output[at + 4] = blue & 0xff
      output[at + 5] = blue >> 8
    }
  }
}

export const decodeJpeg2000NativeGrayFrame = (
  codestream: Uint8Array,
  options: Jpeg2000NativeOptions = {},
): Jpeg2000NativeFrame => decodeJpeg2000NativeFrame(codestream, options)

export const decodeJpeg2000NativeFrame = (
  codestream: Uint8Array,
  options: Jpeg2000NativeOptions & { readonly components?: 1 | 3 } = {},
): Jpeg2000NativeFrame => {
  const limits = resolveLimits(options)
  validateInputSize(codestream.byteLength, limits)
  const layout = options.requireLayout
  const parsed = parseCodestream(codestream, limits, {
    ...(options.allowTrailingBytes === undefined
      ? {}
      : { allowTrailingBytes: options.allowTrailingBytes }),
    ...(options.requireBitPreserving === undefined
      ? {}
      : { requireReversible: options.requireBitPreserving }),
    ...(layout === undefined ? {} : { checkSize: (size: SizeMarker) => checkLayout(size, layout) }),
    ...(options.Ht ? { Ht: options.Ht } : {}),
  })
  if (options.requireHt) {
    for (const tile of parsed.tiles) {
      if (tile.components.some(({ style }) => !style.ht))
        throw invalidInput('DICOM HTJ2K requires HT coding in every tile')
      if (options.requireHt === 'rpcl' && tile.style.progression !== 2)
        throw invalidInput('DICOM HTJ2K Lossless RPCL requires RPCL progression')
    }
  }
  const { components = 1 } = options
  const color = components === 3
  const specifications = parsed.size.components
  const specification = specifications[0]
  if (specifications.length !== components || specification === undefined) {
    throw unsupportedOperation(
      `JPEG 2000 native ${color ? 'color' : 'gray'} decoding does not support ${specifications.length} components`,
    )
  }
  if (specifications.some(({ xSampling, ySampling }) => xSampling !== 1 || ySampling !== 1)) {
    throw unsupportedOperation(
      `JPEG 2000 subsampled ${color ? 'color' : 'gray'} components are unsupported`,
    )
  }
  if (
    color &&
    specifications.some(({ precision, signed }) => signed || precision !== specification.precision)
  )
    throw unsupportedOperation('JPEG 2000 color components must be unsigned and of one precision')
  const width = parsed.size.xSize - parsed.size.xOrigin
  const height = parsed.size.ySize - parsed.size.yOrigin
  validateImageDimensions(width, height, 1, limits)
  if (specification.precision < 1 || specification.precision > 16) {
    throw unsupportedOperation(
      `JPEG 2000 component precision ${specification.precision} is unsupported`,
    )
  }
  const qualification = qualifyJpeg2000Codestream(parsed)
  // Truncated coding passes are only known after packet headers are parsed.
  if (options.requireBitPreserving !== undefined && !qualification.bitPreserving) {
    throw unsupportedOperation(options.requireBitPreserving)
  }
  const bytesPerSample = specification.precision <= 8 ? 1 : 2
  const samples = new Uint8Array(width * height * components * bytesPerSample)
  const findings = { shortened: false }
  // A complete codestream needs no closer look.
  const looked = options.findShortened && !qualification.bitPreserving ? findings : undefined
  for (const tile of parsed.tiles) {
    const rendered = reconstructTile(codestream, parsed, tile, 1, looked)
    const component = rendered.components[0]
    if (component === undefined)
      throw invalidInput('JPEG 2000 reconstructed gray component is missing')
    const x0 = Math.max(tile.x0, parsed.size.xOrigin)
    const y0 = Math.max(tile.y0, parsed.size.yOrigin)
    const x1 = Math.min(tile.x1, parsed.size.xSize)
    const y1 = Math.min(tile.y1, parsed.size.ySize)
    if (color) {
      writeColor(rendered, { x0, y0, x1, y1, size: parsed.size }, samples)
      continue
    }
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const sample = nativeGraySample(
          componentValueAt(component, specification, x, y),
          specification,
        )
        const index = (y - parsed.size.yOrigin) * width + (x - parsed.size.xOrigin)
        if (bytesPerSample === 1) {
          samples[index] = sample & 0xff
          continue
        }
        samples[index * 2] = sample & 0xff
        samples[index * 2 + 1] = (sample >> 8) & 0xff
      }
    }
  }
  return Object.freeze({
    width,
    height,
    precision: specification.precision,
    signed: specification.signed,
    reversibleTransform: qualification.reversibleTransform,
    unquantized: qualification.unquantized,
    bitPreserving: qualification.bitPreserving,
    shortened: findings.shortened,
    samplesLittleEndian: samples,
    consumedBytes: parsed.endOffset,
  })
}
