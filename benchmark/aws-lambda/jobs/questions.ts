import { collect } from 'purejsimage/collect'

const column = (heading: string, unit: string) => ({ each: 'Speed', heading, unit }) as const

/** Four questions about each of three columns. Every answer has its own citation and picture. */
export async function run(file: Uint8Array) {
  const values = Object.fromEntries(
    [1, 2, 3, 4].flatMap((round) => [
      [`flow ${round}`, column('Air flow (m³/min)', 'm³/min')],
      [`noise ${round}`, column('Noise (dB)', 'dB')],
      [`power ${round}`, column('Power (W)', 'W')],
    ]),
  )
  const answer: unknown[] = []
  const pictures: Uint8Array[] = []
  for await (const { lines } of collect([{ name: 'fans.pdf', input: file }], { values }))
    for (const { name, state, value, picture } of lines) {
      answer.push([name, state, value])
      if (picture && pictures.length < 3) pictures.push(picture.bytes)
    }
  return { answer, pictures }
}
