import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { type TestContext, test } from 'node:test'
import { dicomToImages, openDicom } from '@purejsimage/dicom'
import { convert } from 'purejsimage'
import { pixelsOf, same, sha256 } from '../../shared/test/pixels.ts'

const file = (name: string) => new URL(name, import.meta.url).pathname
const frames = file('frames.dcm')
/** PureJsImage 0.30.0 reads no color frames, and it uses no windows and no color tables itself. */
const old = await openDicom(file('color.dcm')).then(
  (dicom) => dicom.close(),
  ({ message }) => String(message),
)

async function open(t: TestContext, ...args: Parameters<typeof openDicom>) {
  const dicom = await openDicom(...args)
  t.after(() => dicom.close())
  return dicom
}

/** An option that TypeScript would refuse. */
const unknown = (options: object) => options

/** Every sample is the nearest whole number. */
const near = (data: ArrayLike<unknown>, expected: readonly number[], from = 0) =>
  expected.every((value, i) => Math.abs(Number(data[from + i]) - value) <= 0.51)

test('the file says its frames, windows, unit and tags', async (t) => {
  const dicom = await open(t, frames)
  const soft = { center: 40, width: 400, explanation: 'SOFT', function: 'LINEAR' }
  assert.deepEqual(
    dicom.frames,
    [0, 1, 2].map((frame) => ({ frame, width: 10, height: 8, window: soft })),
  )
  assert.deepEqual(dicom.windows, [
    soft,
    { center: 600, width: 2800, explanation: 'BONE', function: 'LINEAR' },
  ])
  assert.equal(dicom.unit, 'HU')
  assert.deepEqual(dicom.tags, {
    Modality: 'CT',
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
    TransferSyntaxUID: '1.2.840.10008.1.2.1',
    Rows: 8,
    Columns: 10,
    NumberOfFrames: 3,
    PhotometricInterpretation: 'MONOCHROME2',
    SamplesPerPixel: 1,
    BitsAllocated: 16,
    BitsStored: 16,
    RescaleSlope: 1,
    RescaleIntercept: -1024,
    RescaleType: 'HU',
    PixelSpacing: [0.5, 0.4],
  })
})

test('nothing shows who the patient is', async (t) => {
  const bytes = await readFile(frames)
  assert(bytes.includes('Doe^Jane'))
  const dicom = await open(t, new File([bytes], 'scan.dcm'))
  const { bytes: png, ...image } = await dicom.toImage(0)
  const { data: _, ...values } = await dicom.values(0)
  const failure = await dicom.toImage(9).catch(String)
  const color = await openDicom(file('color.dcm')).catch(String)
  const shown =
    JSON.stringify([dicom, image, values, failure, color]) + Buffer.from(png).toString('latin1')
  assert.doesNotMatch(shown, /Doe|Jane|SECRET|19700102|1\.2\.3/)
})

test('values are in HU, as pydicom reads them', async (t) => {
  const dicom = await open(t, frames)
  const parts = await Promise.all([0, 1, 2].map((frame) => dicom.values(frame)))
  assert(parts.every(({ components }) => components[0]?.unit === 'HU'))
  const all = Float32Array.from(parts.flatMap(({ data }) => Array.from(data, Number)))
  // make-files.py prints this for apply_rescale of pydicom.
  assert.equal(sha256(all), '2c9984d689e6087b2c9c98a6843349b34589088c7287e1b34377b8449ff629bd')
  const stored = await dicom.values(1, {
    stored: true,
    region: { x: 2, y: 0, width: 2, height: 1 },
  })
  assert.deepEqual([stored.sampleType, ...stored.data], ['int16', 380, 420])
})

test('a window gives the picture of pydicom', async (t) => {
  const dicom = await open(t, frames)
  const bone = await dicom.toImage(0, { window: { center: 600, width: 2800 } })
  // make-files.py prints this for apply_windowing of pydicom.
  const expected = [0, 0, 0, 0, 0, 0, 1.46, 5.1, 8.75, 12.39, 1.46, 5.1, 8.75, 12.39, 16.03, 19.68]
  const { data } = await pixelsOf(bone.bytes)
  assert(near(data, expected), String(data.slice(0, 16)))
  assert.deepEqual([bone.width, bone.height, bone.mimeType], [10, 8, 'image/png'])
  assert.equal(bone.notes[0], 'Shown with window center 600 and width 2800.')

  const first = await dicom.toImage(2)
  assert.match(
    first.notes.join('\n'),
    old
      ? /^Shown with window center 40 and width 400, the first window of the file\./
      : /^Values from -160 to 239 HU are .+ first of 2 windows of the file, with center 40 and width 400\./,
  )
  same(first.bytes, (await dicom.toImage(2, { window: { center: 40, width: 400 } })).bytes)
  const core = await convert(frames, { at: { frame: 2 }, range: [-160, 239], format: 'png' })
  same(first.bytes, core.bytes)
  const auto = await dicom.toImage(2, { range: 'auto' })
  assert.match(auto.notes[0] ?? '', /^Values from .+ HU are shown as black to white/)

  // In MONOCHROME1 a small value is white.
  const white = await (await open(t, file('white-is-zero.dcm'))).toImage(0)
  const gray = [0, 0, 0, 0, 0, 0, 0, 5.18, 11.98, 18.78, 0, 5.18, 11.98, 18.78, 25.58, 32.38]
  assert(
    near(
      (await pixelsOf(white.bytes)).data,
      gray.map((value) => 255 - value),
    ),
  )
})

test('a window of width 1 is a step', async (t) => {
  const dicom = await open(t, frames)
  const { bytes } = await dicom.toImage(0, { window: { center: -900, width: 1 } })
  const { data } = await pixelsOf(bytes)
  assert.deepEqual([...data.slice(0, 6)], [0, 0, 0, 0, 255, 255])
})

test('special files are right or say what is missing', async (t) => {
  const sigmoid = await open(t, file('sigmoid.dcm'))
  const curve = await sigmoid.toImage(0)
  const straight = /SIGMOID curve\. The picture uses a straight line/
  if (old) assert.match(curve.notes.join(), straight)
  else {
    // make-files.py prints this for apply_windowing of pydicom.
    const expected = [2.8, 3.41, 4.16, 5.06, 6.15, 7.47, 9.07, 10.99, 13.3, 16.06, 9.07, 10.99]
    assert(near((await pixelsOf(curve.bytes)).data, expected))
  }
  // A window that is chosen is a range for the library.
  const [window] = sigmoid.windows
  assert(window)
  assert.match((await sigmoid.toImage(0, { window })).notes.join(), straight)
  const table = await open(t, file('table.dcm'))
  assert.equal(table.frames[0]?.window?.center, old ? undefined : 8)
  const missing = /has a table for its values\. It is not applied/
  const applied = /This picture uses the values from the value table of the file/
  assert.match((await table.toImage(0)).notes.join(), old ? missing : applied)
  assert.match((await table.toImage(0, { range: [0, 2000] })).notes.join(), missing)
  const own = await open(t, file('own-windows.dcm'))
  assert.deepEqual([own.frames.length, own.windows], [2, []])
  const centers = own.frames.map(({ window }) => window?.center)
  assert.deepEqual(centers, old ? [undefined, undefined] : [100, 200])
  assert.match(
    (await own.toImage(1)).notes.join(),
    old ? /Each frame has its own window, and .+ Update it/ : /with center 200 and width 100/,
  )
})

test('color frames and palettes keep their colors, or the error says why not', async (t) => {
  const palette = await open(t, file('palette.dcm'))
  assert.deepEqual([...(await palette.values(0)).data.slice(0, 5)], [0, 1, 2, 3, 0])
  if (old) {
    assert.match(old, /Samples per Pixel 3 is unsupported/)
    await assert.rejects(palette.toImage(0), /color palette that is not read/)
    return
  }
  const { data } = await pixelsOf((await palette.toImage(0)).bytes)
  assert.deepEqual([...data.slice(0, 12)], [255, 0, 0, 0, 255, 0, 0, 0, 255, 156, 78, 0])
  const color = await open(t, file('color.dcm'))
  assert.deepEqual([color.tags.PhotometricInterpretation, color.windows], ['RGB', []])
  const picture = await color.toImage(0)
  const ramp = Array.from({ length: 240 }, (_, i) =>
    i % 3 === 0 ? 25 * ((i / 3) % 10) : i % 3 === 1 ? 30 * Math.floor(i / 30) : 77,
  )
  assert.deepEqual([...(await pixelsOf(picture.bytes)).data], ramp)
  assert.deepEqual([...(await color.values(0)).data], ramp)
})

test('dicomToImages converts the chosen frames one by one', async () => {
  const seen = []
  for await (const { frame, width, mimeType } of dicomToImages(frames, {
    format: 'jpeg',
    width: 5,
  }))
    seen.push([frame, width, mimeType])
  assert.deepEqual(
    seen,
    [0, 1, 2].map((frame) => [frame, 5, 'image/jpeg']),
  )
  const only = []
  for await (const { frame } of dicomToImages(frames, { frames: [1] })) only.push(frame)
  assert.deepEqual(only, [1])
})

test('bytes, a Blob and a File give the same picture', async (t) => {
  const bytes = await readFile(frames)
  const expected = (await (await open(t, frames)).toImage(1)).bytes
  const buffer = new Uint8Array(bytes).buffer
  for (const input of [bytes, buffer, new Blob([bytes]), new File([bytes], 'a.dcm')])
    same((await (await open(t, input)).toImage(1)).bytes, expected)
})

test('errors say what to do', async (t) => {
  const dicom = await open(t, frames)
  for (const frame of [-1, 3, 0.5]) {
    const expected = { code: 'INVALID_INPUT', message: /has no frame .+Use a number from 0 to 2/ }
    await assert.rejects(dicom.toImage(frame), expected)
    await assert.rejects(dicom.values(frame), expected)
  }
  await assert.rejects(dicom.toImage(0, unknown({ at: { frame: 1 } })), /Remove "at"/)
  await assert.rejects(
    dicom.toImage(0, { window: { center: 40, width: 400 }, range: [0, 1] }),
    /Set "window" without "range"/,
  )
  await assert.rejects(
    dicom.toImage(0, { window: { center: 40, width: 400 }, stored: true }),
    /Set "window" without/,
  )
  for (const width of [0, -5, 0.5, Number.NaN])
    await assert.rejects(
      dicom.toImage(0, { window: { center: 40, width } }),
      /a width of at least 1/,
    )
  await assert.rejects(openDicom('/nowhere/scan.dcm'), /There is no file at "\/nowhere\/scan\.dcm"/)
  await assert.rejects(openDicom((await dicom.toImage(0)).bytes), {
    code: 'UNSUPPORTED_FORMAT',
    message: 'This file is PNG and not DICOM. Use convert from purejsimage.',
  })
  const whole = await readFile(frames)
  await assert.rejects(openDicom(whole.subarray(0, whole.length - 100)), { name: 'ImageError' })
  await assert.rejects(openDicom(whole.subarray(0, 200)), { name: 'ImageError' })
})

test('limits refuse a large file or frame before the work', async (t) => {
  await assert.rejects(openDicom(frames, { limits: { maxInputBytes: 100 } }), {
    code: 'LIMIT_EXCEEDED',
    message: /has \d+ bytes\. Raise maxInputBytes \(100\) in "limits"/,
  })
  // A frame has 10 x 8 values of 16 bits.
  for (const [limits, message] of [
    [{ maxPixels: 79 }, /an image with 80 pixels\. Raise maxPixels \(79\)/],
    [{ maxDecodedBytes: 159 }, /160 decoded bytes\. Raise maxDecodedBytes \(159\)/],
  ] as const) {
    const dicom = await open(t, frames, { limits })
    for (const work of [dicom.toImage(1), dicom.values(1)])
      await assert.rejects(work, { code: 'LIMIT_EXCEEDED', message })
  }
  const exact = await open(t, frames, { limits: { maxPixels: 80, maxDecodedBytes: 160 } })
  assert.equal((await exact.values(1)).data.length, 80)
})

test('a signal and close() end the work', async (t) => {
  const reason = new Error('Enough')
  await assert.rejects(openDicom(frames, { signal: AbortSignal.abort(reason) }), reason)
  const dicom = await open(t, frames)
  await assert.rejects(dicom.toImage(0, { signal: AbortSignal.abort(reason) }), reason)
  const running = dicom.toImage(0)
  dicom.close()
  await assert.rejects(running, /This DICOM is closed\. Open it again/)
  await assert.rejects(dicom.toImage(0), /This DICOM is closed/)
  await assert.rejects(dicom.values(0), /This DICOM is closed/)
})

test('a file that calls itself lossless and was shortened says so', async (t) => {
  const dicom = await open(t, file('../../../tests/fixtures/dicom/display/passes-cut.dcm'))
  if (old) {
    await assert.rejects(dicom.values(1), /rate-truncated codestream/)
    return
  }
  const shortened =
    /calls itself lossless, but its JPEG 2000 data was shortened\. Values can differ/
  for (const frame of [0, 1]) {
    const { report } = await dicom.values(frame)
    const { notes } = await dicom.toImage(frame)
    assert.equal(shortened.test(report), frame === 1)
    assert.equal(notes.filter((note) => shortened.test(note)).length, frame)
  }
})
