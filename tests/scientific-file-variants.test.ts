import { gunzipSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { rasterSampleBytes } from '../src/raster.ts'
import type { ScientificReader } from '../src/scientific/reader.ts'
import { createFitsReader } from '../src/scientific/readers/fits.ts'
import { hdf5Reader } from '../src/scientific/readers/hdf5.ts'
import { metaImageReader } from '../src/scientific/readers/meta-image.ts'
import { mrcReader } from '../src/scientific/readers/mrc.ts'
import { niftiReader } from '../src/scientific/readers/nifti.ts'
import { nrrdReader } from '../src/scientific/readers/nrrd.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { MemorySource } from '../src/source.ts'
import { decodeBlosc } from '../src/zarr/blosc.ts'
import { seriesValues } from './instrument-fixtures.ts'

const fitsReader = createFitsReader()
const unpack = (base64: string) => Uint8Array.from(gunzipSync(Buffer.from(base64, 'base64')))
const text = (value: string) => new TextEncoder().encode(value)
const open = (reader: ScientificReader, name: string, bytes: Uint8Array) =>
  reader.open({ primary: { id: 'primary', name, source: new MemorySource(bytes) } })
/** The values of one dataset, row by row. */
const values = async (reader: ScientificReader, name: string, bytes: Uint8Array, id?: string) => {
  const document = await open(reader, name, bytes)
  const dataset = await document.openDataset(id ?? document.datasets[0]?.id ?? '')
  const axes = dataset.descriptor.axes.map((axis) => axis.id)
  if (axes.length === 1) return seriesValues(dataset)
  const pairs = dataset.descriptor.capabilities.planeReads
  const [x = '', y = ''] =
    pairs.kind === 'ordered-axis-pairs' ? (pairs.pairs[0] ?? []) : [axes[1], axes[0]]
  const length = (id: string) => dataset.descriptor.axes.find((axis) => axis.id === id)?.length ?? 0
  const output = new Array<number>(length(x) * length(y))
  for await (const block of dataset.readPlane({ displayAxes: [x, y], fixedIndices: [] })) {
    const { data, format } = block
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const bytes = rasterSampleBytes(format.sampleType)
    for (let row = 0; row < block.height; row += 1)
      for (let column = 0; column < block.width; column += 1)
        output[(block.y + row) * length(x) + block.x + column] = readRasterSample(
          data,
          view,
          row * block.stride + column * bytes,
          format.sampleType,
        )
    block.release?.()
  }
  return output
}
const upTo = (length: number) => Array.from({ length }, (_, index) => index)

// h5py 3.16.0 with libver='latest': a 3 by 5 uint8 array of 0 to 14 in 2 by 2 chunks.
// "wide" has maxshape (7, None) and "tall" has maxshape (None, 9).
const growing = unpack(
  'H4sIAAAAAAAC/+v0cHHj5ZLiYubgYICB/1DAzQ7hG0DFD93+Venv4RLExFDBJISsEAa4mBgYGRjY+BmAFEt5ZkrqZq' +
    'hOqFBJYk7OfWaomBEDGWBTy0R1sBMYGRgZVRgYmJgYGWEGskJpdjRvMPMwMAowgBwAAhwMrEBXMnNziDEwsDAxMDMC' +
    'jWBRYGER4NrPCNW4hGFIgP93W8xdHT1cgH5SYBFg4UKXh3lnGpSGKRCB0txMEPrMRNe1DIysbK6Onk4MDLBQYIfKXm' +
    'ZGDU0YsMQhPtyBSErnayZmdg5XRxek0AIBU2iIXMcRMueh4rdpFHKuJrfOsDBwMnBxMzDw8DIw8AHtIJRXYHo5oXxi' +
    '88prlqGVV7Y+tGokJa9woOUVc2iAnfOwP4bIK7BQMIbKJrJB6FQ21NDNZRuZeSUlZPUfUF6BpUpInoGnHaQQyYSGED' +
    'O08GZnp0+IuVyYfw6WVwA1MVGdCwcAAA==',
)

it('finds the chunks of an HDF5 dataset that can grow in either direction', async () => {
  const document = await open(hdf5Reader, 'growing.h5', growing)
  for (const name of ['wide', 'tall']) {
    const id = document.datasets.find((entry) => entry.id.includes(name))?.id
    expect(await values(hdf5Reader, 'growing.h5', growing, id), name).toEqual(upTo(15))
  }
})

// h5py: 1,100 uint8 values in chunks of one, with fillvalue 9. Only d[3] = 7 and
// d[1024:1028] = [1, 2, 3, 4] are stored, so the index has two pages.
const paged = unpack(
  'H4sIAAAAAAAC/+3av2pCMRQG8O8kt3obLFTR5S5d3ApF6OQiWMLlDoLgYtW1s4sdOnXvCxR8DqWb6NaHqA+hg0s76L' +
    '2aQDu4OVT4fssh/05yyJi8JTa+MpHRYQhv6wyqh3bN9b8PV1E7sR2FF1X6PdEzCgLkCkiDPE18vgQnE/0s7vdHSDeQ' +
    'MqBEpBUcxnzUBcg1sjNkQlzkIfo2a12GRSBQ+1XazMUlneIsqbv6Jm4mNq3R+NqXrqZGyY4kbtoHwJe5uHn9fN4e0a' +
    '/+vXoiIiIiIiIiIiIiIiIiIiL6vz70ePblPgR03Zv/o4s9/gGgE/iuVNZKB/kdnzNxBlskAAA=',
)

it('reads an HDF5 chunk index with more than 1,024 entries', async () => {
  const expected = new Array<number>(1100).fill(9)
  expected[3] = 7
  expected.splice(1024, 4, 1, 2, 3, 4)
  expect(await values(hdf5Reader, 'paged.h5', paged)).toEqual(expected)
})

// Astropy 8.0.3 CompImageHDU.
const plainTiles = unpack(
  'H4sIAAAAAAAC/+2YS4/aMBRG06dm2Z9wd2lXU+ioms0sAgRkiTw0cSXKpjLEgCWSINujKf3rfaRJCBpok/DoYzP3SC' +
    'wilKNr+X6O7YA4/tAGuIEKKFzCNIlniYwU6AT6hAagNItDJkOopEOoT0Y1vuvMx6RkawiZZqDXKw4HcK0RCaDG9zbz' +
    'xXfRhEtIZluziHisRBKrSp89orbbqx3vyRQyBEEQBEEQ5NGQbycD4rk3YHaIS63O0DZ3/r6EiYiZXINmkyUH/llvNq' +
    'e1vv+6f26fvn8ufK2G+u5FqBe5bjNiEcNkrblqrK9d43u3V59M7lXu24hr8LveB5dW+9pXe765TO5WsGKSRVxzWV3i' +
    'oMEHrd996sB80D6xh73gGN9M8GVYjJiz6SIffpWPfvTtYj7Mruf4t3YQ2L1PPYta5ln9TPverbPxtfzO6+s3AOaf5G' +
    'NMHGvQdL58iER20tRMZH03TaKV5ErxEETE5ntzPX7IW2mG/byR4o3DQdv6ysBV1dd6f3rexmXg/lbexmXgKn1XZ8xH' +
    'GbiavJ3uKwN3xPn8QNJK36DBd0bexpQM7br1Kl8PlPjCi+VKLHlxyTHhuw1Y6Ws3rAen+rqOn0c462fX2ybY3Onn7b' +
    't5L7PlPJFCL6KG+4gRdS3H/mU9KKJiFr44m4OivoVQR3yc8H4DQZB/hWEYF8aGi53fq/Rr+i39nv5I0+zpifHUeGY8' +
    'N14YLw0EQRAEQRAEecT8BCdKW6LAIQAA',
)
// GZIP_2 with quantize_level=0 and quantize_method=1. The header names a dither method, but the
// tiles store exact float32 values.
const exactTiles = unpack(
  'H4sIAAAAAAAC/+2Yv27TQBzHLZCgA0MXZk6A5DJAm7SFLh2cxA0n5Y8bX0rwQHSJL8mVxDb2hTR9BJh5BDaGSh0qMS' +
    'EhRgRLpT4CYuENgLPjqEmxnaYgJMR9pEiR4/vod777Xs6nw6JWUAHYBBEgsAyattWy3Z4HmA22INKBx7BlYtcEkWQg' +
    '0mAtxrfBfdh18RCYmGHAhg4BMygpNaiDGN8K91n9XoO4wG6NzbRHLI/alhfpU2tILeVi+zs3gUwgEAgEAoFA8N/gby' +
    'd1WC5tAjkDS0jJFFR54udl0KAWdoeA4UaXALLHRpvTWN9f3T+n598/B75UQn0DarKOrxv1mFqgMWTES6wvHeNbnarP' +
    'tQee7xuJY9Cy5WoJRfpSKw+mfG3X7jvAwS7uEUbc6BLz8T5u/NXnzRgPtAXVQk4/j69FSdcMekxws+N3P8qHHmtqMB' +
    '5ytlzUKqquq7l6TkGKfKH5jLbKleLIl9IyS6v37wD5d/JhwKKST3q/PI0Ef9NkmPJ517R7jks8j5iA9nB7aqyN07yF' +
    'ZjCdNxi0mB20sS8MXER9d1fT8+fNCAP3p/JmhIGL9K1dYDzCwMXkbX5fGLhzvJ/PSFroyyf4LpA3A8GCGrderXGfR/' +
    'dJsFzRLgkOORpkcgJG+tIJ68G8vmxR8yPM53PegFo9fXY+j9v6cxl327ZLWaeXOL7FcD0olaGu8uk97Wt1bcyo1QaO' +
    'TS0GnvWxxeg+v8T9XfKcdM/4dpRCKun8ZV7fdlUpIWjw+vRqBlWULII7aj0H0UO1Uk/J3KjRPd5qe1KkxHbcGLVcia' +
    'xvndtM3oy4foF2q+URBgYdYo3L9C8HHfAmzof8J3hmPQ2WGjl4fhafw8H4dqh3jj93cT4kEMQjSdJtacSt8Lv/yd94' +
    'uSA9Orn39NKP5sHhUbv2+vjdwe71y++/Hl+TNm4++b7Ibzq95/Bo4NT6rxRWXcp+2QVXpG8n2TfTt3iO43x2Fz4aHx' +
    'bf7q7zu6QX5qeri5JAIBAIBAKBQPAP8RNR8u43wCEAAA==',
)

it('reads FITS tiles without compression, and exact tiles whose header names a dither method', async () => {
  expect(await values(fitsReader, 'plain.fits', plainTiles)).toEqual(
    upTo(12).map((value) => value - 5),
  )
  expect(await values(fitsReader, 'exact.fits', exactTiles)).toEqual(
    upTo(12).map((value) => Math.fround(value / 3)),
  )
  const wrong = plainTiles.slice()
  const at = Buffer.from(wrong).indexOf('NOCOMPRESS')
  wrong.set(text('NEW_METHOD'), at)
  await expect(open(fitsReader, 'wrong.fits', wrong)).rejects.toThrow(/NEW_METHOD/)
})

const wide = [-(2n ** 40n), -1n, 2n ** 33n, 5n]
const int64 = (header: Uint8Array) => {
  const bytes = new Uint8Array(header.length + 32)
  bytes.set(header)
  const view = new DataView(bytes.buffer)
  for (const [index, value] of wide.entries())
    view.setBigInt64(header.length + index * 8, value, true)
  return bytes
}

it('reads 64-bit signed integers from NRRD, MetaImage and NIfTI', async () => {
  const expected = wide.map(Number)
  for (const type of ['int64', 'longlong', 'signed long long int'])
    expect(
      await values(
        nrrdReader,
        'a.nrrd',
        int64(
          text(
            `NRRD0004\ntype: ${type}\ndimension: 2\nsizes: 2 2\nendian: little\nencoding: raw\n\n`,
          ),
        ),
      ),
      type,
    ).toEqual(expected)
  expect(
    await values(
      metaImageReader,
      'a.mha',
      int64(
        text(
          'ObjectType = Image\nNDims = 2\nDimSize = 2 2\nElementType = MET_LONG_LONG\nElementDataFile = LOCAL\n',
        ),
      ),
    ),
  ).toEqual(expected)

  const header = new Uint8Array(352)
  const view = new DataView(header.buffer)
  view.setInt32(0, 348, true)
  for (const [index, value] of [2, 2, 2, 1, 1, 1, 1, 1].entries())
    view.setInt16(40 + index * 2, value, true)
  view.setInt16(70, 1024, true)
  view.setInt16(72, 64, true)
  for (const offset of [76, 80, 84]) view.setFloat32(offset, 1, true)
  view.setFloat32(108, 352, true)
  header.set(text('n+1\0'), 344)
  expect(await values(niftiReader, 'a.nii', int64(header))).toEqual(expected)
  view.setFloat32(112, 2, true)
  await expect(open(niftiReader, 'a.nii', int64(header))).rejects.toThrow(
    'Scaled int64 NIfTI data is unsupported',
  )
})

it('opens an MRC file whose header statistics are not numbers', async () => {
  const bytes = new Uint8Array(1024 + 16)
  const view = new DataView(bytes.buffer)
  for (const [index, value] of [2, 2, 1, 2, 0, 0, 0, 2, 2, 1].entries())
    view.setInt32(index * 4, value, true)
  for (const offset of [40, 44, 48]) view.setFloat32(offset, 1, true)
  for (const offset of [52, 56, 60]) view.setFloat32(offset, 90, true)
  for (const [index, value] of [1, 2, 3].entries()) view.setInt32(64 + index * 4, value, true)
  for (const offset of [76, 80, 84]) view.setFloat32(offset, Number.NaN, true)
  bytes.set(text('MAP DD'), 208)
  for (const [index, value] of [1, Number.NaN, 3, 4].entries())
    view.setFloat32(1024 + index * 4, value, true)
  expect(await values(mrcReader, 'a.mrc', bytes)).toEqual([1, Number.NaN, 3, 4])
})

it('reads Blosc blocks whose elements do not fill whole groups', async () => {
  // numcodecs 0.18.0, Blosc(cname='lz4', clevel=5, shuffle=2): 100 uint16 values, 25 of each.
  const encoded = Uint8Array.from(
    Buffer.from(
      '02013402c8000000c800000032000000140000001a0000001f0001001e1f0102001e1f0202001e1f03020019500003000300',
      'hex',
    ),
  )
  const decoded = await decodeBlosc(encoded, { maxOutputBytes: 200 })
  expect([...new Uint16Array(decoded.slice().buffer)]).toEqual(
    upTo(100).map((value) => Math.floor(value / 25)),
  )
  // One stored block of 7 bytes with elements of 3: the last byte is not shuffled.
  const small = new Uint8Array(31)
  const view = new DataView(small.buffer)
  small.set([2, 1, 0x11, 3])
  view.setInt32(4, 7, true)
  view.setInt32(8, 7, true)
  view.setInt32(12, 31, true)
  view.setInt32(16, 20, true)
  view.setInt32(20, 7, true)
  small.set([1, 4, 2, 5, 3, 6, 7], 24)
  expect([...(await decodeBlosc(small, { maxOutputBytes: 7 }))]).toEqual([1, 2, 3, 4, 5, 6, 7])
})

// GDAL through rasterio: index * 37 - 900 as int16, 8 by 8, COMPRESS=LERC, ENDIANNESS=BIG.
const bigEndianLerc = unpack(
  'H4sIAAAAAAAC//P1ZdBiYGDgYOBlZGBgBrIYgWwGRkYkNhOULQAkmCHsDncgwQYVB2pkFGRgAbMZGFUYRZHExZDMEY' +
    'epYTjNKIOkJhjKZmJgWNIAIhmKgHjT0U9g9SD+KgYIAPEZbNxdHH18U0sSUxJLEu24FBRsPEtScxXyEnNTbZWc/X0D' +
    'glyDgz39/eKDXMNcg4I9nTx9PEMilRRS8nMTM/NslTx9Hd1d44NDgkKdQ0KDXJXsfPyDg32Aemz0QQbZcdnoo9rA4J' +
    'NalGykALL8+J/+Fxzg4IJ4xAHKPg11KAQ8sAeRDQ73D4Boh//3QcoY/jX9rWf8U/Nn4Z9jf17/Ffhr+jfqb/3fJX9P' +
    '/n33T/ifxb/Yf03/lv878+/jf7H/1v8T/rf+X/X//P8vDJIMdgzJDB0MaxkuMXxnlGF0ZExj7GbcwHiV8ReTPJMLUy' +
    'ZTH9NmphtMf5mVmN2Zc5gnMm9jvs3CwKLK4sWSzzKFZSfLPVZmVg1WX9Yi1ukAzk8rku8BAAA=',
)
// GDAL through rasterio: a 32 by 32 int16 map in tiles of 16 with SPARSE_OK=TRUE and nodata
// -9999. Only the top right tile is stored.
const sparse = unpack(
  'H4sIAAAAAAAC/4WR2VMNYBiHn+fUkNGYlKKUzHBlxoylVETZxx0qZf8LzCSRJYxlHFfGGkLdNG6VfYt/wb6GO5cm+5' +
    'LKd45jHFfemd/8nu/93u/9tiVLJpEGZIIpGGh8kEkcSXBGUEqCYxqSxNlJnJ/E85LWzk/iBaaSGvxd0MKQj/HboKpE' +
    'TSRoxL50UoIPBO3dn86Q4Dlh8kI0JX6uRYE7o+nx2gOBu6KR+E1aAu/piMTr22LNfkfkD3T8zSWit+Jf/19MrPztRZ' +
    'V/MsZPPZTYRQxbmZrIpcX8bYZpXdGhsTeLjw9NGJbWGY3ND487HNzQ2FLQ0RDrV3m+um5u7eKq8aVFzUwuCxFebGT4' +
    'nyxGkU0OoxlDLnmMJZ8CxlHIFKYyjekUUcwMSiiljJnMopzZzKGCpSxjOVVUU8MKaqljJatYzRrWso711LORBjbRyG' +
    'a20MRWtrGdHTSzk13s5jBHOMoxjnOCFk5yitO0coaznKONdjrp4iKXuMwVrnKN69zgJre4TTd3uMs97vOAhzziMU94' +
    'yjOe84KX9PCK17yhl/d84COf+MwXvvKN7/ygj5/0h98fJMORZprlKLPNcbRjzDXPseZb4DgLneJUpzndIoudYYmllj' +
    'nTWZY72zlWuNRlLrfKamtcYa11rnSVq13jWte53no32uAmG93sFpvc6ja3u8Nmd7rL3R72iEc95nFP2OJJT3naVs94' +
    '1nO22W6nXV70kpe94lWved0b3vSWt+32jne9530f+NBHPvaJT33mc1/40h5f+do39vreD370k5/94le/+d0f9vnTfg' +
    'cc9BeWxXPepAMAAA==',
)

it('reads LERC in a big-endian TIFF and the missing tiles of a sparse map', async () => {
  expect(await values(tiffReader, 'lerc.tif', bigEndianLerc)).toEqual(
    upTo(64).map((value) => value * 37 - 900),
  )
  expect(await values(tiffReader, 'sparse.tif', sparse)).toEqual(
    upTo(1024).map((value) => (value < 512 && value % 32 >= 16 ? value : -9999)),
  )
})
