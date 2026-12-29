import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { isUint8Array } from 'node:util/types'
import { PNG } from 'pngjs'
import { record } from './result.ts'

export const hash = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')

import { earlier, extra, optional, verifyExtra } from './extra.mts'
export const defaults = ['empty', 'thumbnail', 'page', 'cite', 'plane'] as const
export const jobs = [...defaults, ...Object.keys(extra).filter(optional)]
export type Job = (typeof jobs)[number]
export const proofs = {
  ...extra,
  empty: { kind: 'answer', digest: hash(JSON.stringify('ok')) },
  thumbnail: {
    kind: 'answer+jpeg',
    digest: '9935ac87b1ba90829e6743230a142169df8bc341ee5e7d1f5c16c05cfdd2fab7',
  },
  page: {
    kind: 'answer+rgba',
    digest: '49d3a3ddc8939751136e06056f7c014f4902b56634f5340ffb38a9bffa645bb0',
  },
  cite: {
    kind: 'answer+rgba',
    digest: 'bd1c6f8645ab388f69d22840bf7ee492dc63d709f89c4e111e566fcbad1330cc',
  },
  plane: {
    kind: 'numbers',
    digest: hash(JSON.stringify({ width: 2048, height: 2048, sum: 270532608 })),
  },
}

export function verify(job: Job, result: unknown) {
  assert(record(result) && Array.isArray(result.pictures))
  const { answer, pictures } = result
  if (optional(job)) return verifyExtra(job, answer, pictures)
  const sum = createHash('sha256').update(JSON.stringify(answer))
  if (job === 'empty' || job === 'plane') {
    assert.equal(pictures.length, 0)
    if (job === 'empty') assert.equal(answer, 'ok')
    else assert.deepEqual(answer, { width: 2048, height: 2048, sum: 64.5 * 2048 ** 2 })
    return { digest: sum.digest('hex'), bytes: 0 }
  }
  assert.equal(pictures.length, 1)
  const picture: unknown = pictures[0]
  assert(isUint8Array(picture))
  if (job === 'thumbnail') {
    assert.equal(answer, 'image/jpeg')
    sum.update(picture)
  } else {
    if (job === 'cite') {
      assert(record(answer) && answer.found === 'yes')
      assert(Array.isArray(answer.citations) && answer.citations.length === 1)
      const citation: unknown = answer.citations[0]
      assert(record(citation) && record(citation.value))
      assert.equal(citation.value.value, 23.4)
      assert.equal(citation.value.unit, 'dBm')
      const json = JSON.stringify(answer)
      for (const word of ['23.4', '5.8 GHz', 'Power (dBm)'])
        assert(json.includes(`"text":"${word}"`))
    } else {
      assert.equal(
        hash(JSON.stringify(answer)),
        '95a0846235cf27b4ca875f87fab788fb84ce678650526c25d9179b0dbd17ed39',
      )
    }
    const { width, height, data } = PNG.sync.read(Buffer.from(picture))
    assert.equal(width, job === 'cite' ? 279 : 800)
    assert.equal(height, job === 'cite' ? 45 : 400)
    sum.update(`${width}x${height}:`).update(data)
  }
  const digest = sum.digest('hex')
  assert(digest === proofs[job].digest || digest === earlier[job])
  return { digest, bytes: picture.length }
}

// First image, one large warm call, then the first of each group of 1, 2 and 4.
export const stressChecks = Array.from({ length: 158 }, (_, i) =>
  [0, 26, 151, 152, 154].includes(i)
    ? 'b644bf9ddbc0aaf52de66fc948a63cc075d098e911c47037b1865cb662d3aa9d'
    : 'a505e5a9095483c14bd2f929947f56c53cf1aa74ef5e4f86b6b77b60497d03e1',
)
