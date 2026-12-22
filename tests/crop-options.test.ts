import { expect, it } from 'vitest'
import { type CropOptions, createCropOperation } from '../src/pipeline.ts'

it('names the options of crop when another library is meant', () => {
  const sharp: unknown = { left: 10, top: 20, width: 30, height: 40 }
  expect(() => createCropOperation(sharp as CropOptions)).toThrow(
    'Crop x is missing. Use crop({ x, y, width, height }) with whole pixels.',
  )
})

it('says which numbers crop takes', () => {
  expect(() => createCropOperation({ x: 0.5, y: 0, width: 1, height: 1 })).toThrow(
    'Crop x is invalid. Use whole pixels: x and y from 0, width and height from 1.',
  )
})
