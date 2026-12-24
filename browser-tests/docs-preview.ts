export const previewJpegBytes = 20_518
/** What the examples of the functions in `purejsimage/tools` print. */
export const shortFunctionOutput: Readonly<Record<string, readonly unknown[][]>> = {
  'create-tools': [[480, 296, 2670]],
  'create-convert': [['image/jpeg', 480, 296, true]],
  'create-inspect': [['open', 'JPEG', 1400, 864]],
  'create-locate': [['copy', 148, 90]],
  'create-open-view': [[480, 400, 300, 200]],
  'create-find-copies': [['crop.jpg', 'inside', 'galaxy.jpg'], [0]],
}
export const sampleRanking = [
  { name: 'Recompressed copy', bits: 0 },
  { name: 'Second JPEG', bits: 32 },
]
