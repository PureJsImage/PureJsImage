import { browserRuntime } from '../../src/browser-runtime.ts'
import type { WrittenImage } from '../../src/programs/writer.ts'
import { type ImageSink, Uint8ArraySink } from '../../src/sink.ts'
import { webSink } from '../../src/streams.ts'
import { createSampleWriter, writeTiles } from '../../src/writers/index.ts'

const image: WrittenImage = {
  width: 300,
  height: 200,
  channels: 1,
  type: 'uint16',
  kind: 'values',
  place: { space: 'EPSG:32633', x: 0, y: 0, stepX: 10, stepY: -10 },
}

/** A COG in two passes, which replaces bytes all over the file. */
async function writeCog(sink: ImageSink) {
  const options = { runtime: browserRuntime, tile: 64, holdBytes: 0 }
  const writer = await createSampleWriter('cog', sink, image, options)
  await writeTiles(writer, image, ({ x, y, width, height }) => {
    const data = new Uint16Array(width * height)
    for (let i = 0; i < data.length; i++)
      data[i] = (x + (i % width)) * 7 + (y + Math.floor(i / width)) * 131
    return { x, y, width, height, channels: 1, stride: width, data }
  })
  await sink.close()
  return writer.passes
}

export async function writeToBrowserFile() {
  const root = await navigator.storage.getDirectory()
  const file = await root.getFileHandle('writer.tif', { create: true })
  const passes = await writeCog(webSink(await file.createWritable()))
  const memory = new Uint8ArraySink()
  await writeCog(memory)
  const expected = memory.toUint8Array()
  const bytes = new Uint8Array(await (await file.getFile()).arrayBuffer())
  await root.removeEntry('writer.tif')
  return {
    passes,
    header: [...bytes.subarray(0, 8)],
    equal: bytes.length === expected.length && bytes.every((byte, i) => byte === expected[i]),
  }
}
