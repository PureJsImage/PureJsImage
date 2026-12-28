import { createImageLibrary, type ImageSource } from 'purejsimage/browser'
import { findChanges } from 'purejsimage/changes'
import { cite } from 'purejsimage/cite'
import { openGifAnimation } from 'purejsimage/codecs/gif'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'
import { tiffCodec } from 'purejsimage/codecs/tiff'
import { webpCodec } from 'purejsimage/codecs/webp'
import { openPdfPages } from 'purejsimage/pdf-pages'
import { renderScientificPlane, ScientificReaderRegistry } from 'purejsimage/scientific'
import { tiffReader } from 'purejsimage/scientific/readers/tiff'
import { createConvert } from 'purejsimage/tools'

// Count the bytes handed to the reader, including repeat reads.
function counted(file: Uint8Array, ranges?: number[][]) {
  let readBytes = 0
  function source(bytes = file): ImageSource {
    return {
      size: bytes.length,
      async read(offset, length) {
        const part = bytes.subarray(offset, offset + length)
        ranges?.push([offset, length])
        readBytes += part.length
        return part
      },
    }
  }
  let pageOperations = 0
  function page<T>(operation: Promise<T>) {
    pageOperations++
    return operation
  }
  function result(value: unknown, picture?: Uint8Array) {
    return {
      answer: { value, readBytes, ranges, pageOperations },
      pictures: picture ? [picture] : [],
    }
  }
  return { source, result, page }
}

export async function inspect(file: Uint8Array) {
  const { source, result } = counted(file)
  const image = await createImageLibrary([jpegCodec]).open(source())
  const { width, height } = await image.metadata()
  return result([width, height])
}
export async function resizePhoto(file: Uint8Array) {
  const { source, result } = counted(file)
  const image = await createImageLibrary([jpegCodec]).open(source())
  return result('jpeg', await image.autoOrient().resize({ width: 512 }).jpeg().toUint8Array())
}
export async function drain(file: Uint8Array) {
  const { source, result } = counted(file)
  const image = await createImageLibrary([jpegCodec]).open(source())
  let bytes = 0,
    sum = 2166136261,
    closed = false
  await image
    .resize({ width: 800 })
    .jpeg()
    .toSink({
      async write(part) {
        bytes += part.length
        for (const byte of part) sum = Math.imul(sum ^ byte, 16777619)
      },
      async close() {
        closed = true
      },
      async abort(error) {
        throw error
      },
    })
  return result([bytes, sum >>> 0, closed])
}
export async function alpha(file: Uint8Array) {
  const { source, result } = counted(file)
  const image = await createImageLibrary([pngCodec]).open(source())
  return result('png', await image.resize({ width: 384, kernel: 'nearest' }).png().toUint8Array())
}
export async function plane(file: Uint8Array) {
  const { source, result } = counted(file)
  const image = await createImageLibrary([tiffCodec]).open(source(), { frame: 1 })
  const { data, width, height } = await image.toRaw({ format: 'rgba8' })
  let sum = 0
  for (let i = 0; i < data.length; i += 4) sum += data[i] ?? 0
  return result([width, height, sum])
}
async function region(file: Uint8Array, x: number, y: number, size: number) {
  const { source, result } = counted(file, size === 64 ? [] : undefined)
  const doc = await new ScientificReaderRegistry([tiffReader]).open({
    primary: { id: 'tiles', name: 'tiles.tif', source: source() },
  })
  try {
    const dataset = await doc.openDataset('series-0')
    let sum = 0,
      pixels = 0,
      maximum = 0
    for await (const block of dataset.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x,
      y,
      width: size,
      height: size,
    })) {
      try {
        if (block.format.sampleType !== 'uint16') throw Error('Lost uint16 samples')
        const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
        for (let j = 0; j < block.height; j++)
          for (let i = 0; i < block.width; i++) {
            const value = view.getUint16(j * block.stride + i * 2)
            sum += value
            maximum = Math.max(maximum, value)
            pixels++
          }
      } finally {
        block.release?.()
      }
    }
    if (size === 64) {
      const preview = await renderScientificPlane(dataset, {
        plane: { displayAxes: ['x', 'y'], fixedIndices: [] },
        x,
        y,
        width: size,
        height: size,
        range: { mode: 'explicit', min: 0, max: 65535 },
      })
      let row = 0
      for await (const block of preview.pixels) {
        try {
          if (block.width !== size) throw Error('Incomplete preview')
          for (let j = 0; j < block.height; j++, row++) {
            const py = y + row
            for (let i = 0; i < size; i++) {
              const px = x + i
              const tile = (py >> 8) * 16 + (px >> 8)
              const gray = Math.round((257 * tile + (px % 256) + 3 * (py % 256)) / 257)
              for (let c = 0; c < 3; c++)
                if (block.data[j * block.stride + 3 * i + c] !== gray) throw Error('Wrong preview')
            }
          }
        } finally {
          block.release?.()
        }
      }
      if (row !== size) throw Error('Incomplete preview')
    }
    return result([pixels, sum, maximum])
  } finally {
    await doc.close?.()
  }
}
export const roi = (file: Uint8Array) => region(file, 2020, 2020, 64)
export const depth = (file: Uint8Array) => region(file, 3328, 3328, 512)

export async function rows(file: Uint8Array) {
  const { source, result, page } = counted(file)
  const pdf = await openPdfPages(source())
  try {
    const { lines } = await page(pdf.text(2))
    const answers: string[] = [],
      matches: string[] = []
    for (const fan of ['A,', 'B,']) {
      const start = lines.findIndex((line) => line[0]?.[0] === 'Fan' && line[1]?.[0] === fan)
      if (start < 0) throw Error('Missing fan')
      const table = lines.slice(start + 1, start + 4)
      for (const speed of ['Low', 'Medium', 'High']) {
        const row = table.find((line) => line[0]?.[0] === speed)
        for (const column of [1, 2, 3]) answers.push(row?.[column]?.[0] ?? '')
        if (row?.[3]?.[0] === '23.4') matches.push(speed)
      }
    }
    return result([answers, matches])
  } finally {
    pdf.close()
  }
}
export async function filing(file: Uint8Array) {
  const { source, result, page } = counted(file)
  const pdf = await openPdfPages(source())
  try {
    const { lines } = await page(pdf.text(55))
    const row = lines.find((line) => line[0]?.[0] === 'BNSF')
    const crop = await page(pdf.draw(55, { region: { x: 40, y: 147, width: 520, height: 25 } }))
    const { bytes } = await createConvert({ codecs: [pngCodec] })(crop, { format: 'png' })
    return result([pdf.pages.length, row?.map((word) => word[0])], bytes)
  } finally {
    pdf.close()
  }
}
export async function ambiguous(file: Uint8Array) {
  const { source, result, page } = counted(file)
  const { found, citations, picture } = await page(
    cite(source(), {
      page: 2,
      find: '23.4',
      format: 'png',
    }),
  )
  const matches = citations.map((c) =>
    c.regions.filter((r) => r.role === 'label' || r.role === 'context').map((r) => r.text),
  )
  return result([found, matches], picture?.bytes)
}
async function draw(file: Uint8Array, scan: boolean) {
  const { source, result, page } = counted(file)
  const pdf = await openPdfPages(source())
  try {
    const crop = await page(
      pdf.draw(1, scan ? { width: 637 } : { region: { x: 60, y: 264, width: 480, height: 162 } }),
    )
    const { bytes } = await createConvert({ codecs: [pngCodec] })(crop, { format: 'png' })
    return result('png', bytes)
  } finally {
    pdf.close()
  }
}
export const scan = (file: Uint8Array) => draw(file, true)
export const figure = (file: Uint8Array) => draw(file, false)
export async function webp(file: Uint8Array) {
  const { source, result } = counted(file)
  const image = await createImageLibrary([webpCodec, jpegCodec]).open(source())
  return result('jpeg', await image.resize({ width: 256 }).jpeg().toUint8Array())
}
// The accelerator reads its .wasm file beside the installed module, so this job needs
// node-public. The library falls back to TypeScript without a word. Check that WASM started.
let started = 0
export async function webpWasm(file: Uint8Array) {
  const { source, result } = counted(file)
  const { instantiate } = WebAssembly
  Reflect.set(WebAssembly, 'instantiate', (...values: unknown[]) => {
    started++
    return Reflect.apply(instantiate, WebAssembly, values)
  })
  try {
    const { wasmWebpAccelerator } = await import('purejsimage/accelerators/wasm/webp')
    const codecs = [webpCodec, jpegCodec]
    const image = await createImageLibrary({ codecs, accelerators: [wasmWebpAccelerator] }).open(
      source(),
    )
    const bytes = await image.resize({ width: 256 }).jpeg().toUint8Array()
    if (!started) throw Error('The WASM codec did not start')
    return result('jpeg', bytes)
  } finally {
    WebAssembly.instantiate = instantiate
  }
}
export async function frame(file: Uint8Array) {
  const animation = openGifAnimation(file)
  for await (const current of animation.frames())
    if (current.index === 4)
      return {
        answer: { value: [current.width, current.height, current.index], readBytes: file.length },
        pictures: [current.data],
      }
  throw Error('Missing fifth frame')
}
export async function compare(file: Uint8Array) {
  const { source, result } = counted(file)
  const split = new DataView(file.buffer, file.byteOffset).getUint32(0) + 4
  const report = await findChanges(source(file.subarray(4, split)), source(file.subarray(split)))
  if (report.kind !== 'pictures' || report.failed.length)
    throw Error('Cannot compare both pictures')
  return result(report.pictures.map((p) => p.verdict))
}
export async function model(file: Uint8Array) {
  const { source, result } = counted(file)
  const image = await createImageLibrary([jpegCodec]).open(source())
  const bytes = await image.resize({ width: 768 }).jpeg({ quality: 75 }).toUint8Array()
  if (bytes.length > 100000) throw Error('Vision input over 100000 bytes')
  return result('jpeg', bytes)
}
