import { expect, it } from 'vitest'
import { runTogether } from '../scripts/run-together.ts'

const node = (code: string) => `${JSON.stringify(process.execPath)} -e ${JSON.stringify(code)}`

it('runs every command, keeps its output together and names the ones that fail', async () => {
  const slow = node("console.log('slow 1');setTimeout(()=>console.log('slow 2'),300)")
  const wrong = node("console.error('wrong');process.exitCode=3")
  const quick = node("console.log('quick')")
  const printed: string[] = []
  expect(await runTogether([slow, wrong, quick], 2, (text) => printed.push(text))).toEqual([wrong])
  expect(printed).toHaveLength(3)
  expect(printed.find((text) => text.includes('slow'))).toMatch(/^slow 1\nslow 2\n\nPassed: /u)
  expect(printed.find((text) => text.includes('wrong'))).toMatch(/^wrong\n\nFailed: /u)
  expect(await runTogether([])).toEqual([])
})
