import { JpegXlBitWriter } from '../../src/codecs/jpegxl-modular-encode.ts'

/** An 8x8 image of layers that are 1024x1024, with one byte of data each. */
export const layeredCodestream = (hiddenLayers: number): Uint8Array => {
  const writer = new JpegXlBitWriter()
  writer.writeBits(0x0aff, 16)
  writer.writeBits(1, 1) // The size is a multiple of eight,
  writer.writeBits(0, 5) // 8 pixels high
  writer.writeBits(1, 3) // and square.
  writer.writeBits(3, 2) // Default image metadata and color transform.
  for (let layer = 0; layer <= hiddenLayers; layer += 1) {
    writer.alignToByte()
    writer.writeBits(0, 1)
    writer.writeBits(0, 2) // Regular frame
    writer.writeBits(1, 1) // with Modular coding,
    writer.writeBits(0, 2) // no flags,
    writer.writeBits(0, 2) // no upsampling,
    writer.writeBits(3, 2) // groups of 1024 pixels
    writer.writeBits(0, 2) // and one pass.
    writer.writeBits(1, 1) // Its own position and size:
    for (const offset of [0, 0]) {
      writer.writeBits(0, 2)
      writer.writeBits(offset, 8)
    }
    for (const size of [1_024, 1_024]) {
      writer.writeBits(1, 2)
      writer.writeBits(size - 256, 11)
    }
    writer.writeBits(0, 2) // Replaces what is below.
    writer.writeBits(layer === hiddenLayers ? 1 : 0, 1)
    if (layer < hiddenLayers) {
      writer.writeBits(0, 2) // Not kept as a reference,
      writer.writeBits(0, 1) // and saved after the color transform.
    }
    writer.writeBits(0, 2) // No name.
    writer.writeBits(1, 1) // Default filters.
    writer.writeBits(0, 2) // No extensions.
    writer.writeBits(0, 1) // Sections in order.
    writer.alignToByte()
    writer.writeBits(0, 2)
    writer.writeBits(1, 10)
    writer.alignToByte()
    writer.writeBits(0, 8)
  }
  return writer.finish()
}
