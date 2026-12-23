import { expect, it } from 'vitest'
import { inspect } from '../src/inspect/index.ts'

const header = (lines: readonly string[]) => {
  const fields = [
    'ENVI',
    'samples = 1',
    'lines = 1',
    'bands = 1',
    'data type = 1',
    'byte order = 0',
  ]
  const text = [...fields, 'header offset = 0', ...lines, ''].join('\n')
  return new File([text], 'scene.hdr')
}
const messageOf = async (lines: readonly string[]) => {
  const companions = [new File([Uint8Array.of(7)], 'scene.img')]
  return (await inspect(header(lines), { companions })).message
}
const standard = 'file type = ENVI Standard'

it('says what the reader misses in a file', async () => {
  expect(await messageOf(['interleave = bsq'])).toBe(
    'The file is incomplete or inconsistent with the selected format. Reason: ENVI header requires file type.',
  )
})

it('says which part of a layout has no support, in one short line without control characters', async () => {
  expect(await messageOf([standard, 'interleave = tiled'])).toBe(
    'This reader cannot open the selected layout. Reason: ENVI interleave tiled is unsupported.',
  )
  // The value comes from the file: a terminal color, a mark that turns the text around, and length.
  const hostile = `\u001b[31mred\u202e${'x'.repeat(5000)}`
  const message = (await messageOf([standard, `interleave = ${hostile}`])) ?? ''
  expect(message).toMatch(/Reason: ENVI interleave \[31mred x+…\.$/u)
  expect(message.length).toBeLessThan(300)
})
