import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { convert, openImage, openView } from '../src/index.ts'
import { extract, preview, readPoint } from '../src/inspect/index.ts'

/** Files of tests/fixtures/dicom/make-display.py, which call themselves lossless. */
const folder = 'tests/fixtures/dicom/display'
const file = (name: string) => new Uint8Array(readFileSync(`${folder}/${name}.dcm`))
const saved: unknown = JSON.parse(readFileSync(`${folder}/pydicom.json`, 'utf8'))
const note =
  'This file calls itself lossless, but its JPEG 2000 data was shortened. Values can differ from the original.'

/** One image that misses passes without a loss. */
const idle = file('passes-idle')
/** The first frame is whole. The second one lost a few passes, and the third one many. */
const cut = file('passes-cut')

function pydicom(name: string, frame: number) {
  const text: unknown = saved && typeof saved === 'object' ? Object(saved)[name] : undefined
  if (typeof text !== 'string') throw new Error(`pydicom.json has no ${name}`)
  return Buffer.from(text, 'base64').subarray(frame * 2048, (frame + 1) * 2048)
}

const at = (frame: number) => ({ at: { frame } })
const times = (text: string) => text.split(note).length - 1
const codes = ({ changes }: { readonly changes: readonly { readonly code: string }[] }) =>
  changes.map(({ code }) => code)

describe('Lossless JPEG 2000 of DICOM that misses coding passes', () => {
  it('reads what pydicom reads, and says when bits were cut off', async () => {
    const files = [
      { name: 'passes-idle', bytes: idle, frame: 0, shortened: false },
      { name: 'passes-cut', bytes: cut, frame: 0, shortened: false },
      { name: 'passes-cut', bytes: cut, frame: 1, shortened: true },
      { name: 'passes-cut', bytes: cut, frame: 2, shortened: true },
    ]
    for (const { name, bytes, frame, shortened } of files) {
      const choice = bytes === cut ? at(frame) : {}
      const { data, exact, report, changes } = await openImage(bytes, choice).pixels()
      expect(exact).toBe(!shortened)
      const samples = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
      expect(Buffer.compare(samples, pydicom(name, frame)), name).toBe(0)
      expect(times(report)).toBe(shortened ? 1 : 0)
      expect(changes).toEqual(shortened ? [{ code: 'SOURCE_SHORTENED', message: note }] : [])
    }
  })

  it.each([
    ['whole frame', 0],
    ['shortened frame', 1],
  ])('gives the same note with every picture and value of a %s', async (_, frame) => {
    const choice = at(frame)
    for (const format of ['png', 'tiff', 'npy'] as const) {
      const made = await convert(cut, { format, ...choice })
      expect(codes(made).filter((code) => code === 'SOURCE_SHORTENED')).toHaveLength(frame)
      expect(times(made.report)).toBe(frame)
    }
    const limited = await convert(cut, { format: 'png', maxBytes: 1500, ...choice })
    expect(times(limited.report)).toBe(frame)

    const small = await preview(cut, { width: 16, height: 16, ...choice })
    expect(times((small.notes ?? []).join())).toBe(frame)
    const point = await readPoint(cut, { x: 3, y: 4, ...choice })
    expect(point.notes ?? []).toEqual(frame ? [note] : [])
    const part = await extract(cut, { region: { x: 3, y: 4, width: 2, height: 2 }, ...choice })
    expect(part.notes ?? []).toEqual(frame ? [note] : [])
    expect(times(part.sidecar)).toBe(frame)

    const open = await openView(cut, choice)
    expect(times(open.hidden)).toBe(frame)
    expect(times((await open.zoom({ x: 0, y: 0, width: 8, height: 8 })).hidden)).toBe(frame)
    await open.close()

    const view = await openImage(cut, choice).view()
    expect(view.notes).not.toContain(note)
    await view.tile({ level: 0, x: 0, y: 0 })
    expect(times(view.notes.join())).toBe(frame)
    await view.close()
  })

  it('goes on to the numbers and pictures of programs', async () => {
    const chain = openImage(cut, at(2)).blur({ sigma: 1 }).threshold({ above: 1000 })
    expect(times((await chain.objects().table()).report)).toBe(1)
    expect(times((await chain.look({ panelSize: 64 })).report)).toBe(1)
    const told: string[] = []
    for await (const { notes } of chain.trace({ size: 64 })) told.push(...notes)
    expect(times(told.join())).toBe(1)
  })

  it('looks at every frame that an answer reads', async () => {
    const stack = await openImage(cut, { at: { frame: 'all' } }).file({ format: 'ome-tiff' })
    expect(times(stack.report)).toBe(1)
    expect(codes(stack)).toContain('SOURCE_SHORTENED')
    const sheet = await preview(cut, { contactSheet: { count: 2 } })
    expect(sheet.notes).toEqual([note])

    const whole = openImage(cut, at(0))
    const mixed = await whole.compare({ with: { file: cut, ...at(2) } }).table()
    expect(mixed.report).toContain(`(compare): ${note}`)
    expect(times(mixed.report)).toBe(1)
  })
})
