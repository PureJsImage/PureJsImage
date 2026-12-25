// Each child imports one browser entry. Sharp and the fixture generator stay in the parent.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { limits, size } from './endpoint.ts'

const versions = ['0.17.0', '0.21.0', 'installed'] as const
const version = versions.find((name) => name === process.argv[2])
if (version) {
  const input = readFileSync(0)
  const images =
    version === '0.17.0'
      ? (await import('purejsimage-old/browser')).createImageLibrary([
          (await import('purejsimage-old/codecs/jpeg')).jpegCodec,
        ])
      : version === '0.21.0'
        ? (await import('purejsimage-021/browser')).createImageLibrary([
            (await import('purejsimage-021/codecs/jpeg')).jpegCodec,
          ])
        : (await import('purejsimage/browser')).createImageLibrary([
            (await import('purejsimage/codecs/jpeg')).jpegCodec,
          ])
  const photo = await images.open(input, { limits })
  const bytes = await photo.autoOrient().resize(size).jpeg({ quality: 80 }).toUint8Array()
  process.stderr.write(String(process.resourceUsage().maxRSS))
  process.stdout.write(bytes)
} else {
  const { progressive } = await import('./fixtures.ts')
  const { default: sharp } = await import('sharp')
  const input = await progressive()
  const results = versions.map((name) => ({ name, peaks: [] as number[], output: Buffer.alloc(0) }))
  for (let round = 0; round < 3; round++) {
    for (const result of round % 2 === 0 ? results : results.toReversed()) {
      const child = spawnSync(process.execPath, ['memory.ts', result.name], { input })
      assert.equal(child.status, 0, child.stderr.toString())
      const kib = Number(child.stderr.toString())
      assert(Number.isSafeInteger(kib) && kib > 0)
      result.peaks.push(kib)
      if (round === 0) {
        result.output = child.stdout
        const { info } = await sharp(result.output).raw().toBuffer({ resolveWithObject: true })
        assert.deepEqual([info.width, info.height], [960, 720])
      }
      assert(result.output.equals(child.stdout), 'Outputs of one version differ')
    }
  }
  for (const { name, peaks, output } of results) {
    const median = peaks.sort((a, b) => a - b)[1]
    assert(median)
    console.log(
      name,
      (median / 1024).toFixed(1),
      'MiB median peak RSS,',
      output.byteLength,
      'bytes',
    )
  }
}
