import { expect, it } from 'vitest'
import { recognizeInputFormat } from '../src/input-format.ts'
import { inspect } from '../src/inspect/index.ts'
import { everyFormat } from './support/every-format.ts'

// Files that need more than their name and contents.
const needsHelp: Readonly<Record<string, { reason: string; code: string }>> = {
  'purejsimage/astro-zarr': {
    reason: 'The sample is one file of a Zarr folder. Open the folder instead.',
    code: 'UNSUPPORTED_PROFILE',
  },
  'purejsimage/geo/iris': {
    reason: 'IRIS files have no fixed extension, and "raw" can hold anything.',
    code: 'UNKNOWN_FORMAT',
  },
  'purejsimage/codecs/heif': {
    reason: 'HEIC needs its own import because of patents.',
    code: 'EXPLICIT_OPT_IN',
  },
}
// The ordinary reader opens these too. Map information needs the geo reader by name.
const shared: Readonly<Record<string, string>> = {
  'purejsimage/geo/geotiff': 'purejsimage/tiff',
  'purejsimage/geo/geozarr': 'purejsimage/zarr',
  'purejsimage/geo/envi': 'purejsimage/envi',
  'purejsimage/geo/netcdf4': 'purejsimage/netcdf4',
}

it.each(everyFormat)('recognizes $id without a reader', async ({ id, input }) => {
  const { primary, companions } = await input()
  const result = await inspect(primary.source, {
    ...(primary.name ? { name: primary.name } : {}),
    ...(companions ? { companions } : {}),
  })
  const help = needsHelp[id]
  if (help) {
    expect(result.code, help.reason).toBe(help.code)
    return
  }
  expect(result.status).toBe('open')
  const short = (value = '') => value.replace(/^purejsimage\/(?:codecs\/)?/u, '')
  expect(short(result.reader?.id)).toBe(short(shared[id] ?? id))
})

it('still recognizes a cursor file', () => {
  const cursor = new Uint8Array(32)
  cursor.set([0, 0, 2, 0, 1, 0, 16, 16])
  expect(recognizeInputFormat(cursor)).toEqual({ name: 'CUR' })
  expect(recognizeInputFormat(cursor.subarray(0, 4))).toEqual({ name: 'CUR' })
})
