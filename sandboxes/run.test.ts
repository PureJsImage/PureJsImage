import { expect, test } from 'vitest'
import { digest } from '../benchmark/isolates/hosts/result.ts'
import { thumbnailDigest } from './run.ts'

test('the offline thumbnail checks the answer and every JPEG byte like the matrix', () => {
  const jpeg = Uint8Array.of(255, 216, 255, 217)
  const answer = { answer: 'image/jpeg', pictures: [jpeg] }
  const expected = digest('thumbnail', answer)
  expect(thumbnailDigest(answer).digest).toBe(expected)
  jpeg[2] = 1
  expect(thumbnailDigest(answer).digest).not.toBe(expected)
  expect(() => thumbnailDigest({ ...answer, answer: 'image/png' })).toThrow()
  expect(() => thumbnailDigest({ ...answer, pictures: [] })).toThrow()
})
