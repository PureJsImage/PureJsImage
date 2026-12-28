// Check photo and scan pins against a second decoder and resizer before accepting them.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { proofs, verify } from './check.mts'
import { prepare, target } from './prepare.mts'
import { record } from './result.ts'

const checkout = target('.')
try {
  for (const [job, width, height] of [
    ['thumbnail', 800, 533],
    ['progressive', 512, 341],
    ['exif-rotated', 512, 768],
    ['webp', 256, 320],
    ['model-prep', 768, 512],
    ['scan-page', 637, 978],
  ] as const) {
    const scan = job === 'scan-page'
    if (scan && !process.env.PJI_SCAN_PNG) continue
    const { assets } = await prepare(checkout, job, false)
    const input = readFileSync(join(assets, `${job}.bin`))
    const module: unknown = await import(pathToFileURL(join(assets, `${job}.mjs`)).href)
    assert(record(module) && typeof module.run === 'function')
    const result: unknown = await module.run(new Uint8Array(input))
    assert(record(result) && Array.isArray(result.pictures))
    const output: unknown = result.pictures[0]
    assert(output instanceof Uint8Array)
    const { data, info } = await sharp(output)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    assert.equal(info.width, width)
    assert.equal(info.height, height)
    const source = scan
      ? await sharp(process.env.PJI_SCAN_PNG)
          .extend({ bottom: 3, background: 'white' })
          .png()
          .toBuffer()
      : input
    const reference = await sharp(source)
      .autoOrient()
      .resize(width, height, { fit: 'fill' })
      .removeAlpha()
      .raw()
      .toBuffer()
    assert.equal(data.length, reference.length)
    let squared = 0
    for (let i = 0; i < data.length; i++) squared += ((data[i] ?? 0) - (reference[i] ?? 0)) ** 2
    const error = Math.sqrt(squared / data.length) / 255
    console.log(job, width, height, output.length, error)
    assert(error < 0.03)
    if (job === 'model-prep') assert(output.length <= 100000)
    if (job === 'thumbnail') {
      let checksum = 2166136261
      for (const byte of output) checksum = Math.imul(checksum ^ byte, 16777619)
      verify('thumbnail-sink', {
        answer: { readBytes: input.length, value: [output.length, checksum >>> 0, true] },
        pictures: [],
      })
    }
    assert.equal(verify(job, result).digest, proofs[job].digest)
  }
} finally {
  checkout.close()
}
