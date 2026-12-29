import { expect, it } from 'vitest'
import { convert, explainConvert } from '../src/convert/index.ts'
import { inspect } from '../src/inspect/index.ts'
import { pdf } from './helpers/pdf.ts'

it('opens a PDF whose first bytes look like plain text', async () => {
  const scan = pdf()
  const file = Buffer.concat([Buffer.from('scan\n'), scan])
  const recipe = { format: 'png' } as const
  expect((await convert(file, recipe)).bytes).toEqual((await convert(scan, recipe)).bytes)
})

const lfs = `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 12\n`

it('does not call a JPEG after an ID3 tag audio', async () => {
  const tag = Buffer.from('ID3\x04\0\0\0\0\x01\0', 'latin1')
  const input = Buffer.concat([tag, Buffer.alloc(128), Buffer.from([255, 216, 255, 224])])
  await expect(convert(input, { format: 'png' })).rejects.toMatchObject({
    details: { input: 'unknown' },
  })
})

it.each([
  ['photo.jpg', '', /^The file is empty\. Choose an image or check the download\.$/u],
  ['photo.jpg', lfs, /^This is a Git LFS pointer\. .*"git lfs pull"/u],
  ['photo.png', '\n<!DOCTYPE html>\n<html><body>404</body></html>', /^This is an HTML page/u],
  ['photo.webp', '\ufeff<html lang="en"></html>', /^This is an HTML page/u],
  ['photo.png', '{"error":"not found"}', /^This is JSON text/u],
  ['photo.png', '[]', /^This is JSON text/u],
  ['photo.jpg', 'plain words', /text.*image/iu],
  ['photo.jpg', 'sample\u0000words', /^No reader confirmed this input/u],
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

it('points SVG uploads to the rasterizer', async () => {
  const file = new File(['<svg width="8" height="8"/>'], 'drawing.png')
  const message = /SVG.*rasterizeSvg.*purejsimage\/svg.*convert\(rasterizeSvg\(text\),/u
  expect(await inspect(file)).toMatchObject({ status: 'recognized', code: 'SIGNATURE_ONLY' })
  await expect(explainConvert(file, { format: 'png' })).rejects.toThrow(message)
  await expect(convert(file, { format: 'png' })).rejects.toThrow(message)
})

it('reports the memory restriction for a grid stored as text', async () => {
  const grid = new File(
    ['ncols 2\nnrows 2\nxllcorner 0\nyllcorner 0\ncellsize 1\n1 2\n3 4\n'],
    'map.asc',
  )
  const recipe = { format: 'png' } as const
  await expect(convert(grid, recipe)).resolves.toMatchObject({ width: 2, height: 2 })
  const limited = convert(grid, recipe, { maxManagedBytes: 1 << 24 })
  await expect(limited).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  await expect(limited).rejects.not.toHaveProperty('details.input')
})

it('checks a late HEIC brand before calling an upload media', async () => {
  const header = Buffer.alloc(2052)
  header.writeUInt32BE(header.length)
  header.write('ftypisom', 4)
  header.fill('iso2', 16, 2048)
  header.write('heic', 2048)
  await expect(inspect(header)).resolves.toMatchObject({ code: 'EXPLICIT_OPT_IN' })
  await expect(
    convert(header, { format: 'png' }, { maxManagedBytes: 1 << 24 }),
  ).rejects.not.toHaveProperty('details.input')
})
