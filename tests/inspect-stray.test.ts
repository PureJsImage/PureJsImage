import { expect, it } from 'vitest'
import { convert } from '../src/convert/index.ts'
import { inspect } from '../src/inspect/index.ts'

const lfs = `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 12\n`

it.each([
  ['photo.jpg', '', /^The file is empty\.$/u],
  ['photo.jpg', lfs, /^This is a Git LFS pointer\. .*"git lfs pull"/u],
  ['photo.png', '\n<!DOCTYPE html>\n<html><body>404</body></html>', /^This is an HTML page/u],
  ['photo.webp', '\ufeff<html lang="en"></html>', /^This is an HTML page/u],
  ['photo.png', '{"error":"not found"}', /^This is JSON text/u],
  ['photo.png', '[]', /^This is JSON text/u],
  ['photo.jpg', 'plain words', /^No reader confirmed this input/u],
] as const)('says what %s is when it holds %j', async (name, text, message) => {
  const result = await inspect(new File([text], name))
  expect(result).toMatchObject({ status: 'unsupported', code: 'UNKNOWN_FORMAT' })
  expect(result.message).toMatch(message)
  await expect(convert(new File([text], name), { format: 'png' })).rejects.toThrow(message)
})

it('never quotes the file', async () => {
  const { message } = await inspect(new File(['{"token":"secret"}'], 'photo.png'))
  expect(message).not.toContain('secret')
})
