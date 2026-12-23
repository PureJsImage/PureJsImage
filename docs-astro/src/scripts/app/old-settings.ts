// Links and JSON of the crop and resize playground that was at this address before.
import { regionAround } from './output.ts'
import type { Values } from './program.ts'

const defaults = {
  width: 240,
  height: 240,
  fit: 'cover',
  format: 'jpeg',
  quality: 82,
  x: 50,
  y: 50,
}

function whole(value: unknown, name: string, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    throw new Error(`${name} must be a whole number from ${min} to ${max}.`)
  return value
}

/** Those links always showed one sample of this size. */
const sample = { width: 384, height: 256 }

export function recipeOfSettings(value: Values): Values {
  if (Object.keys(value).some((key) => !Object.hasOwn(defaults, key)))
    throw new Error('Only width, height, fit, format, quality, x and y are allowed.')
  const { fit, format, ...numbers } = { ...defaults, ...value }
  if (!['cover', 'contain', 'inside', 'fill'].includes(fit))
    throw new Error('Choose cover, contain, inside or fill for fit.')
  if (format !== 'jpeg' && format !== 'png') throw new Error('Choose jpeg or png for format.')
  const width = whole(numbers.width, 'Width', 1, 2048)
  const height = whole(numbers.height, 'Height', 1, 2048)
  const quality = whole(numbers.quality, 'Quality', 1, 100)
  const [x, y] = [whole(numbers.x, 'X', 0, 100), whole(numbers.y, 'Y', 0, 100)]
  const moved = fit === 'cover' && (x !== 50 || y !== 50)
  return {
    format,
    width,
    height,
    ...(fit === 'inside' ? {} : { fit }),
    ...(format === 'jpeg' ? { quality } : {}),
    ...(moved ? { region: regionAround(sample, { width, height }, { x, y }) } : {}),
  }
}

export function recipeOfHash(hash: string): Values {
  if (hash.length > 180) throw new Error('This settings link is too long.')
  const values: Record<string, string | number> = {}
  for (const [key, item] of new URLSearchParams(hash.slice(1))) {
    if (!Object.hasOwn(defaults, key) || Object.hasOwn(values, key))
      throw new Error('Check this link for unknown or repeated settings.')
    values[key] = /^\d+$/u.test(item) ? Number(item) : item
  }
  return recipeOfSettings(values)
}
