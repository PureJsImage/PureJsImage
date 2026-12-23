import sharp from 'sharp'
import { expect, it } from 'vitest'
import { openImage } from '../src/blocks/index.ts'
import { convert } from '../src/convert/index.ts'
import { NoRoom } from '../src/engine/memory.ts'
import { preview } from '../src/inspect/index.ts'
import { WcsConvergenceError, WcsDomainError } from '../src/scientific/astronomy/wcs.ts'

it('names the inspection error and keeps its code', async () => {
  await expect(openImage(new Uint8Array(100))).rejects.toMatchObject({
    name: 'InspectionError',
    code: 'UNSUPPORTED_FORMAT',
  })
})

it.each([
  [new NoRoom('full'), 'NoRoom', 'LIMIT_EXCEEDED'],
  [new WcsDomainError('TAN'), 'WcsDomainError', 'INVALID_INPUT'],
  [new WcsConvergenceError('failed'), 'WcsConvergenceError', 'INVALID_INPUT'],
] as const)('names %s and keeps its code', (error, name, code) => {
  expect(error).toMatchObject({ name, code })
})

it('explains how to open a photo when axes were supplied', async () => {
  const photo = await sharp({ create: { width: 3, height: 2, channels: 3, background: 'red' } })
    .png()
    .toBuffer()
  const options = { axes: ['x', 'y'] } as const
  const message =
    'This picture has fixed horizontal and vertical axes. Leave out "axes". Use "region" to crop it.'
  await expect(openImage(photo, options)).rejects.toThrow(message)
  await expect(preview(photo, options)).rejects.toThrow(message)
  await expect(convert(photo, { ...options, format: 'png' })).rejects.toThrow(message)
})
