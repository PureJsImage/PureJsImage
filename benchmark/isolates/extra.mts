import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { isUint8Array } from 'node:util/types'
import { PNG } from 'pngjs'
import { record } from './result.ts'

function input(id: string, bytes: number, sha256: string) {
  return { id, bytes, sha256 }
}
const photo = input(
  'geyser',
  1534636,
  'a0350082cc3561ecae3c776ed32eb82becc5e27907a7a9d99d0916d959d1c6fc',
)
const fans = input(
  'fans',
  31142,
  '706b42cbb842cd95a650f73a0cfac4ab1ba84448cb643dec966aa7c6d049af8a',
)
const tiles = input(
  'tiles',
  664517,
  '750c358c080db3ff27b28976e50a8a9f6c1c48892ff8a0feb5e99ca37f9a124a',
)
const portrait = input(
  'portrait',
  649032,
  '50b2aad522622443c9ecbba41353360dd144127b3248a96cd814b1f8691e44b7',
)
const alpha = '384x256:132fd622ae9d28e282e5e8e6c8bca36d3e7e6f37d321ecd83b8536265fad6390'
const table = [
  [
    '8.1',
    '31.5',
    '12.6',
    '11.4',
    '38.2',
    '17.9',
    '15.2',
    '44.7',
    '23.4',
    '9.0',
    '33.1',
    '14.2',
    '13.6',
    '41.0',
    '23.4',
    '18.3',
    '48.9',
    '31.7',
  ],
  ['High', 'Medium'],
]
const hash = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex')
function task(
  operation: keyof typeof import('./operations.mts'),
  source: ReturnType<typeof input>,
  value: unknown,
  picture = '',
  api = 'browser',
) {
  const kind = picture ? (value === 'jpeg' ? 'jpeg' : 'rgba') : 'numbers'
  return {
    operation,
    input: source,
    api: `purejsimage/${api}`,
    kind,
    digest: hash(JSON.stringify([value, picture])),
  }
}
export const extra = {
  'inspect-large': task('inspect', photo, [6000, 4000]),
  progressive: task(
    'resizePhoto',
    input(
      'progressive',
      1410433,
      '527ec5c48282758e5db3de1fde6ac9d9afb2ebd2fca7438627965e64a71c8cb4',
    ),
    'jpeg',
    '5a5d545da87b1b9fde2c207477f900a3ea92f96cf705952cd8436abc028926bc',
  ),
  'exif-rotated': task(
    'resizePhoto',
    input('rotated', 563634, 'd51cd8118585df842f47c4dbf11b2a31c855ef1279f47edca187c7c1b8cfd15c'),
    'jpeg',
    'c2fb829581b4cffb0be380d77e8184f94b1f7b1105f8a4b2b72cc9b371b80912',
  ),
  'png-alpha': task(
    'alpha',
    input('alpha', 184946, '00877f09e51373e2c5b653a52626f14eb8a74836cb249960c7da39454a58888c'),
    'png',
    alpha,
  ),
  'png-alpha-sink': task(
    'alpha',
    input('alpha', 184946, '00877f09e51373e2c5b653a52626f14eb8a74836cb249960c7da39454a58888c'),
    true,
  ),
  'png-interlaced': task(
    'alpha',
    input('adam7', 381975, '6f7ac9e7fd8badeaabbf43bdc7ce0626d46179a9a6c1b3fb48ba643b7ee4f60e'),
    'png',
    alpha,
  ),
  'thumbnail-sink': task('drain', photo, [84236, 2833750637, true]),
  'scan-page': task(
    'scan',
    input('haeckel', 397937, 'c21f02b94ac7a2aa7087b265b7e1028f46a5afc3a4b4622c48ebc8a7c0273af1'),
    'png',
    '637x978:b586f880b1cbc19089e967c6b69239bd5dc44db4986bec6df64e15d446298770',
    'pdf-pages',
  ),
  filing: task(
    'filing',
    input('filing', 1852116, '6aa0a501680c50a57e0a1a2e841b46800e1fed828a8a7889d83d8eae7953e4bb'),
    [150, ['BNSF', '5,031', '5,087', '5,946']],
    '520x25:9d9ccb544e19435d34c66011f8b20a8a14facf78340c353d4f9ded1aa60baf9a',
    'pdf-pages',
  ),
  ambiguous: task(
    'ambiguous',
    fans,
    [
      'unclear',
      [
        ['High', 'Fan A, 25 cm'],
        ['Medium', 'Fan B, 30 cm'],
      ],
    ],
    '737x118:ad343d7eff5b139ba7834428b3fea7df9b951704b6a9292c7279d3ba9f091d6b',
    'cite',
  ),
  'report-rows': task('rows', fans, table, '', 'pdf-pages'),
  figure: task(
    'figure',
    fans,
    'png',
    '480x162:d7a68887ce4ceb69c35f0d35afb0d348530432098c0198fbbcd11a82e20c082d',
    'pdf-pages',
  ),
  'stack-plane': task(
    'plane',
    input(
      'deflate-stack',
      348510,
      'bda9413254c3a904109a0d423c0a5927b6d126d1aa3e217bc9f8d29021ed707f',
    ),
    [2048, 2048, 270532608],
  ),
  'tiled-roi': task('roi', tiles, [4096, 137226496, 35092], '', 'scientific'),
  'high-depth': task('depth', tiles, [262144, 15595339776, 62186], '', 'scientific'),
  webp: task(
    'webp',
    portrait,
    'jpeg',
    '2996793169a4470b0e95dd5f0de28b672bb4b18ce8c78378e51092710f541fe2',
  ),
  // The accelerator must give the same JPEG.
  'webp-wasm': task(
    'webpWasm',
    portrait,
    'jpeg',
    '2996793169a4470b0e95dd5f0de28b672bb4b18ce8c78378e51092710f541fe2',
  ),
  frame: task(
    'frame',
    input('box', 95166, 'cac50c006181509f3b7662284c024d60bc3bccdfabc3db20ad41831a448bb43e'),
    [200, 200, 4],
    'fe73f0b276fb4d8fb3b833bbe93ab86802dcb623348ac9ac0780147033efd139',
    'codecs/gif',
  ),
  'compare-4k': task(
    'compare',
    input('screens', 1306535, 'e0bb2ea25cc76b7cb79be7f2ebf54dc0ecd2d66f59c263c339d0d721bbcd3c31'),
    ['edited'],
    '',
    'changes',
  ),
  'model-prep': task(
    'model',
    photo,
    'jpeg',
    '1bf1e9e9030f04abecab7e78f22662ad04789e64e21e11d955f36a4531934037',
  ),
}
/** Pictures of 0.32.0 that have other pixels now. Only an older build may return them. */
export const earlier: Readonly<Record<string, string | undefined>> = {
  thumbnail: 'ab32e9798dbcd3493b18534c1fac7859877531d829e19e7ef1ed53727770bdc3',
  progressive: hash('["jpeg","54a392e101b5715065e8147d80d7ce8139fcae97cf6bc0561a435ab4caeb862f"]'),
  'exif-rotated': hash(
    '["jpeg","a6c0a33b1e48f064fd41b0609e0f3bfe16a487e847856cc972f3bea8096d54e9"]',
  ),
  'thumbnail-sink': hash('[[83318,829731178,true],""]'),
  'model-prep': hash('["jpeg","993402eeb8272b8dae51671c12970bb0a544bdda38758401e6b4ec6dba99ae7c"]'),
}
export function optional(name: string): name is keyof typeof extra {
  return Object.hasOwn(extra, name)
}
export function verifyExtra(job: keyof typeof extra, answer: unknown, pictures: unknown[]) {
  assert(record(answer))
  const { readBytes, value } = answer
  assert(typeof readBytes === 'number' && Number.isSafeInteger(readBytes) && readBytes > 0)
  const expected = extra[job]
  if (job === 'tiled-roi' || job === 'inspect-large')
    assert(readBytes < expected.input.bytes, 'Full read')
  assert.equal(pictures.length, expected.kind === 'numbers' ? 0 : 1)
  let picture = '',
    bytes = 0
  if (pictures.length) {
    const data = pictures[0]
    assert(isUint8Array(data))
    bytes = data.length
    if (expected.kind === 'rgba' && job !== 'frame') {
      const png = PNG.sync.read(Buffer.from(data))
      picture = `${png.width}x${png.height}:${hash(png.data)}`
    } else picture = hash(data)
  }
  if (job === 'thumbnail-sink' && Array.isArray(value) && typeof value[0] === 'number')
    bytes = value[0]
  const digest = hash(JSON.stringify([value, picture]))
  assert(digest === expected.digest || digest === earlier[job])
  const counters: Record<string, number> = { readBytes }
  if (job === 'tiled-roi') {
    const expectedRanges = [
      [0, 4],
      [0, 4096],
      [309906, 5198],
      [351488, 5196],
    ]
    assert.deepEqual(answer.ranges, expectedRanges)
    assert.equal(readBytes, 14494)
    for (const [i, range] of expectedRanges.entries()) {
      const [offset, length] = range
      assert(offset !== undefined && length !== undefined)
      counters[`read${i}OffsetBytes`] = offset
      counters[`read${i}LengthBytes`] = length
    }
  }
  if (['scan-page', 'filing', 'report-rows', 'figure', 'ambiguous'].includes(job)) {
    const count = job === 'filing' ? 2 : 1
    assert.equal(answer.pageOperations, count)
    counters.pageOperations = count
  }
  return { digest, bytes, readBytes, counters }
}
