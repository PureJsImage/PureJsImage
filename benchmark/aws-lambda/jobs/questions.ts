import { collect } from 'purejsimage/collect'

const column = (heading: string, unit: string) => ({ each: 'Speed', heading, unit }) as const

/**
 * One question about each of three columns. Never repeat a question here, because an answer
 * that can be reused would make this job look faster than real work.
 */
const values = {
  flow: column('Air flow (m³/min)', 'm³/min'),
  noise: column('Noise (dB)', 'dB'),
  power: column('Power (W)', 'W'),
}

/** Every answer has its own citation and picture. */
export async function run(file: Uint8Array) {
  const answer: unknown[] = []
  const pictures: Uint8Array[] = []
  for await (const { lines } of collect([{ name: 'fans.pdf', input: file }], { values }))
    for (const { name, state, value, picture } of lines) {
      answer.push([name, state, value])
      if (picture && pictures.length < 3) pictures.push(picture.bytes)
    }
  return { answer, pictures }
}
