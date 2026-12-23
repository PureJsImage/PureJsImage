import { readFile, stat } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import examples from '../docs-astro/src/data/compare-examples.json' with { type: 'json' }
import { compareCommand } from '../src/blocks/compare/cli.ts'

const site = 'docs-astro/public'

// The website and the guide print these numbers. Run node scripts/compare-samples.ts to change them.
it.each(examples)('gives the published numbers for the $id sheet', async (example) => {
  const { command, files, sheet, noise, changes } = example
  const paths = new Map(files.map(({ name, href }) => [name, site + href]))
  const [args = ''] = command.replace('npx purejsimage compare ', '').split(' --sheet ')
  const found = await compareCommand(
    args.split(' ').map((arg) => paths.get(arg) ?? arg),
    AbortSignal.timeout(60_000),
  )
  expect(found).toMatchObject({
    different: expect.closeTo(example.different, 4),
    similarity: expect.closeTo(example.similarity, 3),
    ciede2000: expect.closeTo(example.ciede2000, 2),
    ...(noise === null ? {} : { noise }),
    ...(changes.length ? { changes } : {}),
  })
  expect('changes' in found).toBe(changes.length > 0)
  expect('noise' in found).toBe(noise !== null)

  const { width, height } = await sharp(site + sheet.src).metadata()
  expect({ width, height }).toEqual({ width: sheet.width, height: sheet.height })
  for (const href of [sheet.src, ...files.map((file) => file.href)])
    expect((await stat(site + href)).size).toBeLessThan(150_000)

  const guide = await readFile('docs/compare-tool.md', 'utf8')
  expect(guide).toContain(`\n${command}\n`)
  expect(guide).toContain(`${(100 * example.different).toFixed(2)}%`)
  if (noise !== null) expect(guide).toContain(`noise of ${noise} out of 255`)
  for (const { x, y } of changes) expect(guide).toContain(`(${x}, ${y})`)
})
