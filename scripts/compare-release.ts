import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

// Run the same probes and inputs in separate processes. Only the library changes.
function sample(root: string) {
  const runner = join(root, 'scripts/release-samples.ts')
  const output = execFileSync(process.execPath, [runner, resolve('tests/fixtures')], {
    encoding: 'utf8',
  })
  const values: unknown = JSON.parse(output)
  if (!values || typeof values !== 'object' || Array.isArray(values))
    throw new Error('Invalid release comparison output')
  return new Map<string, unknown>(Object.entries(values))
}

const tag =
  process.argv[2] ??
  execFileSync(
    'git',
    ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', '--exclude', '*-*', 'HEAD^'],
    { encoding: 'utf8' },
  ).trim()
if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error('Expected a local release tag such as v0.24.0')

function previous() {
  const root = mkdtempSync(join(tmpdir(), 'purejsimage-compare-'))
  try {
    const archive = join(root, 'source.tar')
    execFileSync('git', ['archive', '--output', archive, `refs/tags/${tag}`, 'package.json', 'src'])
    execFileSync('tar', ['-xf', archive, '-C', root])
    mkdirSync(join(root, 'scripts'))
    const runner = 'scripts/release-samples.ts'
    copyFileSync(runner, join(root, runner))
    return sample(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const before = previous()
const after = sample(process.cwd())
// Only accept the reviewed pair of results. Reverting a correction also fails.
const gray = (width: number, height: number, ...values: number[]) => [
  width,
  height,
  ...values.flatMap((v) => [v, v, v, 255]),
]
const reviewed: Record<string, readonly [unknown, unknown]> = {}
if (tag === 'v0.24.0') {
  for (const format of ['png', 'webp', 'avif'])
    reviewed[`orientation/${format}`] = [
      [null, 4, 2],
      [6, 2, 4],
    ]
  for (const name of ['gray.png', 'gray.jxl'])
    reviewed[name] = [
      gray(7, 1, 0, 255, 255, 255, 255, 255, 255),
      gray(7, 1, 0, 0, 64, 128, 191, 255, 255),
    ]
  reviewed.window1 = [
    [0, 255, 0, 255, 0, 255, 0, 255],
    [0, 127, 0, 127, 0, 127, 0, 127],
  ]
  reviewed.window2 = [
    [0, 255, 255, 255],
    [0, 63, 127, 191],
  ]
  for (const ext of ['pgm', 'tif', 'jxl']) reviewed[`window2/${ext}`] = reviewed.window2
  reviewed['window16/jp2'] = [
    [0, 0],
    [64, 128],
  ]
  reviewed.window4 = [
    [255, 255],
    [63, 127],
  ]
  // sRGB overlays on tagged PNG canvases.
  reviewed.linear16 = [
    [2, 1, 128, 64, 0, 255, 144, 128, 127, 255],
    [2, 1, 55, 13, 0, 255, 144, 91, 127, 255],
  ]
  reviewed.gamma16 = [
    [2, 1, 137, 71, 0, 255, 153, 137, 136, 255],
    [2, 1, 128, 64, 0, 255, 153, 133, 136, 255],
  ]
  reviewed['p3-16'] = [
    [2, 1, 138, 59, 0, 255, 147, 127, 127, 255],
    [2, 1, 128, 64, 1, 255, 137, 132, 155, 255],
  ]
  // The default APNG frame is linear. Web thumbnails now render it in sRGB.
  reviewed['color/over.png/resize/webp'] = [
    gray(3, 2, 33, 51, 65, 33, 51, 65),
    gray(3, 2, 97, 119, 137, 97, 119, 137),
  ]
  reviewed['color/over.png/resize/jpeg'] = [
    gray(3, 2, 28, 48, 66, 28, 48, 66),
    gray(3, 2, 96, 118, 139, 96, 118, 139),
  ]
  reviewed['color/over.png/turn/webp'] = [
    gray(2, 3, 64, 64, 45, 45, 31, 31),
    gray(2, 3, 140, 140, 118, 118, 99, 99),
  ]
  reviewed['color/over.png/turn/jpeg'] = [
    gray(2, 3, 67, 67, 47, 47, 29, 29),
    gray(2, 3, 140, 140, 117, 117, 97, 97),
  ]
  reviewed['color/over.png/crop/webp'] = [
    gray(2, 2, 51, 72, 51, 72),
    gray(2, 2, 115, 140, 115, 140),
  ]
  reviewed['color/over.png/crop/jpeg'] = [
    gray(2, 2, 47, 68, 47, 68),
    gray(2, 2, 118, 140, 118, 140),
  ]
  // Lanczos overshoots the opaque edge. Use filtered alpha before clamping it.
  // The two source pixels produce identical rows, or identical columns after the turn.
  const rows = (...row: number[]) => [3, 2, ...row, ...row]
  const columns = (...column: number[]) => [
    2,
    3,
    ...column.slice(0, 4),
    ...column.slice(0, 4),
    ...column.slice(4, 8),
    ...column.slice(4, 8),
    ...column.slice(8),
    ...column.slice(8),
  ]
  reviewed['color/overlay.webp/resize/raw'] = [
    rows(128, 64, 0, 255, 170, 85, 0, 192, 255, 139, 0, 118),
    rows(123, 62, 0, 255, 170, 85, 0, 192, 255, 139, 0, 118),
  ]
  reviewed['color/overlay.webp/resize/png'] = reviewed['color/overlay.webp/resize/raw']
  reviewed['color/overlay.webp/resize/webp'] = [
    rows(134, 67, 0, 255, 165, 84, 0, 192, 246, 140, 23, 118),
    rows(129, 63, 0, 255, 170, 89, 0, 192, 251, 145, 28, 118),
  ]
  reviewed['color/overlay.webp/resize/jpeg'] = [
    rows(128, 66, 5, 255, 187, 125, 64, 255, 255, 199, 137, 255),
    rows(122, 62, 0, 255, 190, 130, 68, 255, 255, 201, 139, 255),
  ]
  reviewed['color/overlay.webp/turn/raw'] = [
    columns(255, 139, 0, 118, 170, 85, 0, 192, 128, 64, 0, 255),
    columns(255, 139, 0, 118, 170, 85, 0, 192, 123, 62, 0, 255),
  ]
  reviewed['color/overlay.webp/turn/png'] = reviewed['color/overlay.webp/turn/raw']
  reviewed['color/overlay.webp/turn/webp'] = [
    columns(246, 139, 29, 118, 180, 82, 0, 192, 141, 65, 0, 255),
    columns(241, 140, 35, 118, 175, 83, 0, 192, 137, 66, 0, 255),
  ]
  reviewed['color/overlay.webp/turn/jpeg'] = [
    columns(255, 199, 134, 255, 187, 124, 59, 255, 131, 68, 3, 255),
    columns(255, 199, 137, 255, 187, 127, 65, 255, 123, 63, 1, 255),
  ]
}
if (tag === 'v0.28.0') {
  // JPEG files were up to half a level too dark. The new pixels equal libjpeg-turbo's. For the color
  // bars that holds without subsampling, because libjpeg repeats colors in images this narrow.
  const image = (width: number, height: number, ...rgb: number[]) => [
    width,
    height,
    ...rgb.flatMap((v, i) => (i % 3 === 2 ? [v, 255] : [v])),
  ]
  const wide = (...row: number[]) => image(3, 2, ...row, ...row)
  const pair = (...row: number[]) => image(2, 2, ...row, ...row)
  reviewed['color/overlay.webp/resize/jpeg'] = [
    wide(122, 62, 0, 190, 130, 68, 255, 201, 139),
    wide(122, 62, 0, 190, 130, 68, 255, 202, 139),
  ]
  reviewed['color/overlay.webp/crop/jpeg'] = [
    pair(183, 130, 66, 253, 200, 136),
    pair(184, 130, 66, 254, 200, 136),
  ]
  const flat = (width: number, height: number, ...rgb: number[]) =>
    image(width, height, ...Array.from({ length: width * height }, () => rgb).flat())
  for (const name of ['city-16x16-reference.qoi', 'city-16x16-ffmpeg-rle.tga']) {
    reviewed[`small-codecs/${name}/resize/jpeg`] = [flat(3, 2, 4, 6, 9), flat(3, 2, 5, 6, 10)]
    reviewed[`small-codecs/${name}/turn/jpeg`] = [flat(2, 3, 3, 5, 8), flat(2, 3, 4, 5, 9)]
    reviewed[`small-codecs/${name}/crop/jpeg`] = [flat(2, 2, 4, 6, 9), flat(2, 2, 5, 6, 10)]
  }
  const bars = 'small-codecs/colorbars-4x4-16bit.ppm'
  reviewed[`${bars}/resize/jpeg`] = [
    wide(111, 115, 76, 92, 90, 81, 191, 172, 222),
    wide(111, 116, 76, 93, 91, 79, 191, 173, 223),
  ]
  const turned = (...rows: number[][]) => image(2, 3, ...rows.flatMap((rgb) => [...rgb, ...rgb]))
  reviewed[`${bars}/turn/jpeg`] = [
    turned([145, 196, 237], [83, 94, 102], [165, 93, 39]),
    turned([145, 197, 237], [84, 94, 103], [165, 94, 40]),
  ]
  reviewed[`${bars}/crop/jpeg`] = [
    pair(50, 96, 142, 162, 189, 244),
    pair(50, 97, 143, 161, 191, 245),
  ]
}
let unchanged = 0
let expected = 0
let failed = 0
for (const key of new Set([...before.keys(), ...after.keys(), ...Object.keys(reviewed)])) {
  const old = before.get(key)
  const current = after.get(key)
  if (!reviewed[key] && isDeepStrictEqual(old, current)) {
    unchanged++
    continue
  }
  if (isDeepStrictEqual(reviewed[key], [old, current])) {
    expected++
    continue
  }
  failed++
  console.error(
    `${key} differs from expectations. ${tag} gave ${JSON.stringify(old)}, checkout gave ${JSON.stringify(current)}`,
  )
  process.exitCode = 1
}
console.log(
  `Compared ${unchanged + expected + failed} cases with ${tag}. ${unchanged} unchanged, ${expected} expected changes, ${failed} failed.`,
)
