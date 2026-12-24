import { expect, it } from 'vitest'
import { type CropOptions, createCropOperation } from '../src/pipeline.ts'

it('names the options of crop when those of another library are used', () => {
  const sharp: unknown = { left: 10, top: 20, width: 30, height: 40 }
  expect(() => createCropOperation(sharp as CropOptions)).toThrow(
    'Crop x is invalid. Use x, y, width, height',
  )
})
