import sharp, { type Sharp } from 'sharp'
import { describe, expect, it } from 'vitest'
import { findChanges } from '../src/changes/node.ts'

describe('pictures without detail', () => {
  const svg = (body: string) =>
    sharp(
      Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">${body}</svg>`),
    )
  const verdict = async (old: Sharp, next: Sharp) => {
    const { counts } = await findChanges(await old.toBuffer(), await next.toBuffer())
    return Object.keys(counts)
  }

  it('sees another color of a picture with one color', async () => {
    const full = (color: string) => svg(`<rect width="64" height="64" fill="${color}"/>`)
    const red = full('rgb(212,40,20)')
    expect(await verdict(red.png(), full('rgb(20,135,20)').png())).toEqual(['edited'])
    expect(await verdict(red.png(), red.clone().jpeg())).toEqual(['same'])
  })

  it('does not call pictures the same when other parts are transparent', async () => {
    const mark = '<circle cx="30" cy="30" r="20" fill="#036"/>'
    const clear = svg(mark)
    const white = svg(`<rect width="64" height="64" fill="#fff"/>${mark}`)
    expect(await verdict(clear.png(), white.png())).toEqual(['unclear'])
    expect(await verdict(clear.png(), clear.clone().webp())).toEqual(['same'])
  })
})
