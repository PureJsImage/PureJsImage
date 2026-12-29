import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { convert, explainConvert, MemoryBudget } from '../src/convert/node.ts'
import { requireMemory } from '../src/pass-memory.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { streamBytes, streamSource } from '../src/stream-source.ts'

const recipe = { format: 'jpeg', width: 23 } as const
const fixture = (progressive = false) =>
  sharp({ create: { width: 61, height: 41, channels: 3, background: 'red' } })
    .jpeg({ progressive })
    .toBuffer()
const MiB = 1024 * 1024

function upload(bytes: Uint8Array, n = bytes.length) {
  const cancel = vi.fn()
  let p = 0
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        controller.enqueue(bytes.subarray(p, p + n))
        p += n
        if (p >= bytes.length) controller.close()
      },
      cancel,
    },
    { highWaterMark: 0 },
  )
  return { stream, cancel }
}

function output() {
  const sink = new Uint8ArraySink()
  const write = vi.spyOn(sink, 'write')
  const close = vi.spyOn(sink, 'close')
  const abort = vi.spyOn(sink, 'abort')
  return { sink, write, close, abort }
}

async function run(
  stream: ReadableStream<Uint8Array>,
  bytes: number,
  target: ReturnType<typeof output>,
  signal?: AbortSignal,
) {
  const options = signal ? { signal } : {}
  return convert(stream, recipe, {
    ...options,
    inputBytes: bytes,
    maxManagedBytes: 16000000,
    sink: target.sink,
  })
}

it('accepts one byte at a time and waits for the last pull before closing', async () => {
  const input = await fixture()
  const expected = await convert(input, recipe)
  const { stream } = upload(input, 1)
  const target = output()
  await run(stream, input.length, target)
  expect(target.sink.toUint8Array()).toEqual(expected.bytes)
  expect(target.close).toHaveBeenCalledOnce()
  expect(target.abort).not.toHaveBeenCalled()
})

it('pins the start, reads across a wrap and refuses an expired offset', async () => {
  const bytes = new Uint8Array(4 * MiB)
  bytes.set(await fixture())
  for (let i = MiB / 2; i < bytes.length; i++) bytes[i] = i % 239
  const { stream } = upload(bytes)
  const reserve = vi.fn()
  const source = streamSource(stream, bytes.length, { reserve })
  expect(source.requiredBytes).toBe(5 * MiB + MiB / 4)
  expect(reserve).toHaveBeenCalledWith(source.requiredBytes)
  expect(await source.read(MiB - 17, 35)).toEqual(bytes.slice(MiB - 17, MiB + 18))
  expect(await source.read(0, 32)).toEqual(bytes.slice(0, 32))
  await expect(source.read(MiB / 2, 1)).rejects.toThrow(
    'Pass the bytes, a file, or a source that can be read again',
  )
  await expect(source.read(0, 1)).rejects.toThrow('cancelled')
})

it('reserves the full backing store of a chunk before the first pull', async () => {
  const input = await fixture()
  const bytes = new Uint8Array(4 * MiB)
  bytes.set(input)
  const view = bytes.subarray(0, input.length)
  const expected = streamBytes(input.length)
  const { stream } = upload(view)
  expect(() =>
    streamSource(stream, input.length, { reserve: (n) => requireMemory(n, expected - 1) }),
  ).toThrow('maxManagedBytes')
  expect(stream.locked).toBe(false)
  const source = streamSource(upload(view).stream, input.length, {
    reserve: (n) => requireMemory(n, expected),
  })
  await source.finish()
  const small = upload(view)
  await expect(
    streamSource(small.stream, input.length, { maxChunkBytes: input.length }).finish(),
  ).rejects.toThrow('smaller chunks')
})

it.each(['short', 'long', 'missing end', 'late profile', 'progressive', 'oversize header'])(
  'aborts once before output for %s',
  async (kind) => {
    let bytes = await fixture(kind === 'progressive')
    if (kind === 'missing end') bytes = bytes.subarray(0, -2)
    if (kind === 'late profile')
      bytes = Buffer.concat([
        bytes.subarray(0, -2),
        Buffer.from([255, 226, 0, 16]),
        Buffer.from('ICC_PROFILE\0\x01\x01', 'binary'),
        bytes.subarray(-2),
      ])
    if (kind === 'oversize header') {
      const comment = Buffer.alloc(65536)
      comment.set([255, 254, 255, 254])
      bytes = Buffer.concat([
        bytes.subarray(0, 2),
        ...Array.from({ length: 9 }, () => comment),
        bytes.subarray(2),
      ])
    }
    const target = output()
    const { stream, cancel } = upload(bytes, 1000)
    const length = bytes.length + (kind === 'short' ? 1 : kind === 'long' ? -1 : 0)
    const failed = run(stream, length, target)
    if (kind === 'progressive') await expect(failed).rejects.toThrow('Progressive JPEG')
    else if (kind === 'late profile')
      await expect(failed).rejects.toThrow('late JPEG color profile')
    else if (kind === 'oversize header') await expect(failed).rejects.toThrow('512 KiB')
    else
      await expect(failed).rejects.toMatchObject({
        code: kind === 'long' ? 'INVALID_INPUT' : 'TRUNCATED_INPUT',
      })
    if (kind === 'oversize header') expect(cancel).toHaveBeenCalledOnce()
    expect(target.write).not.toHaveBeenCalled()
    expect(target.abort).toHaveBeenCalledOnce()
    expect(target.close).not.toHaveBeenCalled()
  },
)

it('cancels a pending read even when producer cancellation never settles', async () => {
  const ready = Promise.withResolvers<void>()
  const cancel = vi.fn(() => new Promise<void>(() => {}))
  const stream = new ReadableStream<Uint8Array>(
    {
      pull() {
        ready.resolve()
      },
      cancel,
    },
    { highWaterMark: 0 },
  )
  const controller = new AbortController()
  const target = output()
  const result = run(stream, 5000, target, controller.signal)
  await ready.promise
  const reason = Error('disconnected')
  controller.abort(reason)
  await expect(result).rejects.toBe(reason)
  expect(cancel).toHaveBeenCalledOnce()
  expect(target.abort).toHaveBeenCalledOnce()
})

it('waits for a slow final chunk and checks for excess data before close', async () => {
  const input = await fixture()
  const ready = Promise.withResolvers<void>()
  const next = Promise.withResolvers<void>()
  let sent = false
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(c) {
        if (!sent) {
          sent = true
          c.enqueue(input)
          return
        }
        ready.resolve()
        await next.promise
        c.enqueue(Uint8Array.of(1))
      },
    },
    { highWaterMark: 0 },
  )
  const target = output()
  const result = run(stream, input.length, target)
  await ready.promise
  expect(target.close).not.toHaveBeenCalled()
  next.resolve()
  await expect(result).rejects.toThrow('exceeds inputBytes')
  expect(target.abort).toHaveBeenCalledOnce()
})

it('aborts when the producer was cancelled before opening', async () => {
  const { stream } = upload(await fixture())
  await stream.cancel()
  const target = output()
  await expect(run(stream, 800, target)).rejects.toMatchObject({ code: 'TRUNCATED_INPUT' })
  expect(target.abort).toHaveBeenCalledOnce()
  expect(target.write).not.toHaveBeenCalled()
})

it.each([true, false])(
  'checks a long trailer before committing streamed output, managed=%s',
  async (managed) => {
    const input = await fixture()
    const expected = await convert(input, recipe)
    const bytes = new Uint8Array(2 * MiB)
    bytes.set(input)
    const { stream } = upload(bytes, 65536)
    const target = output()
    await expect(
      managed
        ? run(stream, bytes.length + 1, target)
        : convert(stream, recipe, { inputBytes: bytes.length + 1, sink: target.sink }),
    ).rejects.toMatchObject({
      code: 'TRUNCATED_INPUT',
      details: { bytesWritten: expected.size },
    })
    expect(target.write).toHaveBeenCalled()
    expect(target.close).not.toHaveBeenCalled()
    expect(target.abort).toHaveBeenCalledOnce()
  },
)

it('cancels the input even when the sink fails first', async () => {
  const bytes = new Uint8Array(2 * MiB)
  bytes.set(await fixture())
  const { stream, cancel } = upload(bytes, 65536)
  const target = output()
  const error = Error('sink stopped')
  target.write.mockRejectedValue(error)
  await expect(run(stream, bytes.length, target)).rejects.toBe(error)
  expect(target.abort).toHaveBeenCalledOnce()
  expect(cancel).toHaveBeenCalledOnce()
})

it.each([false, true])(
  'offers repeatable bytes under a limit, progressive=%s',
  async (progressive) => {
    const input = await fixture(progressive)
    const request = progressive ? recipe : { ...recipe, maxBytes: 1200 }
    const memoryBudget = new MemoryBudget(16 * MiB)
    const target = output()
    const options = { inputBytes: input.length, memoryBudget }
    const failure = {
      code: 'UNSUPPORTED_OPERATION',
      details: {
        stage: 'plan',
        input: 'stream',
        limit: 'maxManagedBytes',
        allowed: memoryBudget.maxBytes,
        bytesWritten: 0,
        alternatives: [{ change: 'bytes', sameOutput: true }],
      },
    }
    await expect(
      convert(upload(input).stream, request, { ...options, sink: target.sink }),
    ).rejects.toMatchObject(failure)
    await expect(explainConvert(upload(input).stream, request, options)).rejects.toMatchObject(
      failure,
    )
    expect(target.abort).toHaveBeenCalledOnce()
    expect(target.write).not.toHaveBeenCalled()
    expect(memoryBudget.usedBytes).toBe(0)
    expect(await convert(input, request, { memoryBudget })).toEqual(await convert(input, request))
    expect(memoryBudget.usedBytes).toBe(0)
  },
)

it('charges the stream window once and also reads without a limit', async () => {
  const bytes = await fixture()
  const inputBytes = bytes.length
  const ordinary = await convert(bytes, recipe)
  expect(await convert(upload(bytes).stream, recipe, { inputBytes })).toEqual(ordinary)
  const options = { maxManagedBytes: 1 }
  const base = await explainConvert(bytes, recipe, options)
  const { stream } = upload(bytes)
  const plan = await explainConvert(stream, recipe, { ...options, inputBytes })
  const required = plan.managedMemory?.requiredBytes
  if (!required) throw Error(plan.managedMemory?.reason)
  expect(required).toBe((base.managedMemory?.requiredBytes ?? 0) + streamBytes(inputBytes))
  const memoryBudget = new MemoryBudget(required)
  expect(await convert(upload(bytes).stream, recipe, { inputBytes, memoryBudget })).toEqual(
    ordinary,
  )
  expect(memoryBudget.usedBytes).toBe(0)
  await expect(
    convert(upload(bytes).stream, recipe, { inputBytes, maxManagedBytes: required - 1 }),
  ).rejects.toMatchObject({ details: { bytesWritten: 0 } })
})
