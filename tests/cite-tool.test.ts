import { spawnSync } from 'node:child_process'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import {
  citeBrowserExample,
  citeLinkExample,
  citeNodeExample,
  citeNodeOutput,
  citePrompt,
  citeShellExample,
} from '../docs-astro/src/data/cite-examples.ts'
import { pack } from '../docs-astro/src/scripts/app/pack.ts'
import {
  citationsOf,
  holdsCitation,
  publicAddress,
  readLink,
  readText,
  writeLink,
} from '../docs-astro/src/scripts/cite/link.ts'
import {
  factsOf,
  namedTitle,
  pictureName,
  roleName,
  savingOf,
  short,
  shownValue,
  whereOf,
} from '../docs-astro/src/scripts/cite/words.ts'
import { citeAnswers, type Search } from '../docs-astro/src/scripts/cite/work.ts'
import { openCitation as openInBrowser } from '../src/cite/index.ts'
import { cite, openCitation } from '../src/cite/node.ts'

const folder = 'docs-astro/public/demo-data/app/cite'
const json = await readFile(`${folder}/fans-citation.json`, 'utf8')
const [citation] = citationsOf(json)
if (!citation) throw new Error('The sample holds no citation')
const address = 'https://files.example/fans%201.pdf?v=1&x=2'

it('brings a citation and an address through a link', async () => {
  const hash = await writeLink(citation, address)
  expect(hash).toMatch(/^#v1=[\w-]+&file=https%3A/u)
  expect(hash.length).toBeLessThan(1100)
  expect(holdsCitation(hash)).toBe(true)
  expect(await readLink(hash)).toEqual({ citations: [citation], address })
  expect(await readText(` https://purejsimage.com/cite/${hash}\n`)).toEqual({
    citations: [citation],
    address,
  })
  // As the guide writes it.
  const plain = `#citation=${encodeURIComponent(JSON.stringify(citation))}`
  expect(await readLink(plain)).toEqual({ citations: [citation] })
  expect(holdsCitation('#code')).toBe(false)
})

it('takes a citation, a list and an answer of cite', () => {
  expect(citationsOf(JSON.stringify([citation, citation]))).toHaveLength(2)
  expect(citationsOf(JSON.stringify({ found: 'yes', citations: [citation] }))).toEqual([citation])
  expect(() => citationsOf(JSON.stringify({ found: 'no', citations: [] }))).toThrow('no citation')
  expect(() => citationsOf('hello')).toThrow('not JSON')
  expect(() => citationsOf('{"citation":1}')).toThrow(
    'This citation is damaged: "file" must be an object.',
  )
  expect(() => citationsOf(JSON.stringify(Array(65).fill(citation)))).toThrow('at most 64')
  expect(() => citationsOf(' '.repeat(2 ** 20 + 1))).toThrow('too long')
})

it('refuses links that are too long, damaged or point to a private place', async () => {
  await expect(readLink(`#v1=${'A'.repeat(40_000)}`)).rejects.toThrow('too long')
  await expect(readLink('#v1=%%%')).rejects.toThrow('damaged')
  await expect(readLink('#citation=%E0%A4%A')).rejects.toThrow('damaged')
  // A megabyte of spaces packs into a kilobyte.
  await expect(readLink(`#v1=${await pack(' '.repeat(3 * 2 ** 20))}`)).rejects.toThrow('more text')
  for (const bad of [
    'http://files.example/a.pdf',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://name:secret@files.example/a.pdf',
    `https://files.example/${'a'.repeat(2048)}`,
  ]) {
    expect(() => publicAddress(bad)).toThrow('https://')
    const hash = `${await writeLink(citation)}&file=${encodeURIComponent(bad)}`
    await expect(readLink(hash)).rejects.toThrow('https://')
  }
  const long = { ...citation, notes: Array.from({ length: 64 }, () => randomText(1900)) }
  await expect(writeLink(long)).rejects.toThrow('too long for a link')
})
/** Letters that do not compress well. */
let seed = 7
function randomText(length: number) {
  return Array.from({ length }, () => {
    seed = (seed * 48271) % 2147483647
    return String.fromCharCode(33 + (seed % 90))
  }).join('')
}

it('names a place, its parts and the result in plain words', async () => {
  expect(whereOf(citation)).toBe('Page 2, row “High”, in “Fan A, 25 cm”, under “Power (W)”')
  // Running text has no row label. Its line tells the places of one page apart.
  const line = `${'Many words stand before. '.repeat(6)}The Value is 7.${' More follows.'.repeat(9)}`
  const [place] = citation.regions
  if (!place) throw new Error('The sample has no place')
  const told = whereOf({
    ...citation,
    find: 'value',
    regions: [place, { ...place, role: 'row', text: line }],
  })
  expect(told).toMatch(/^Page 2, “….+The Value is 7\..+…”$/u)
  expect(told.length).toBeLessThan(110)
  expect(roleName('place', citation)).toBe('The value')
  const { find: _find, ...part } = citation
  expect(roleName('place', part)).toBe('The place')
  expect(pictureName({})).toBe('the picture')
  expect(pictureName({ dataset: 1, at: { z: 4 } })).toBe('dataset 1, z 4')
  expect(short('abcdef', 4)).toBe('abc…')
  expect([savingOf(135, 1496), savingOf(100, 100), savingOf(150, 100)]).toEqual([
    '91% less',
    'the same',
    '50% more',
  ])

  const newer = await openCitation(citation, { file: `${folder}/fans-2.pdf` })
  expect(factsOf(newer).map(({ good, text }) => [good, text])).toEqual([
    [false, 'Another file'],
    [false, 'Other words'],
    [false, 'Other pixels'],
  ])
  const none = { same: 'unclear', checks: { file: false } } as const
  expect(factsOf(none)[1]).toEqual({ good: undefined, text: 'No words compared' })
})

it('answers a question by names with the value, and says when it is not sure', async () => {
  const { citeMake } = citeAnswers
  const file = new File([await readFile(`${folder}/fans-1.pdf`)], 'fans-1.pdf')
  const budget = { for: 'claude', maxTokens: 400 }
  const { signal } = new AbortController()
  const ask = async (question: Search) => {
    const { found, doubts, citations } = await citeMake({ file, question, budget }, signal)
    const [first] = citations
    const values = citations.map(shownValue)
    return { title: namedTitle(found, values[0] ?? '', doubts.length), values, doubts, first }
  }

  const power = await ask({ row: 'High', heading: 'Power (W)', near: 'Fan A' })
  expect(power).toMatchObject({ title: 'Found: 23.4 W', doubts: [] })
  expect(power.first && roleName('place', power.first)).toBe('The value')
  expect(await ask({ row: 'High', heading: 'Power (W)' })).toMatchObject({
    title: 'Not sure',
    values: ['23.4 W', '31.7 W'],
  })
  expect(await ask({ row: 'Fan A, 25 cm', heading: 'Power (W)' })).toMatchObject({
    title: 'The cell is empty',
    doubts: [expect.stringMatching(/^This cell is empty/u)],
  })
  expect(await ask({ row: 'Turbo', heading: 'Power (W)' })).toMatchObject({ title: 'Not found' })
  expect(namedTitle('yes', '48 °C', 1)).toBe('Found, with a note: 48 °C')
})

// The title of this table is "Air flow, noise and power of both fans.", so it has a word of each column.
it.each([
  ['fan A low', 'fan A medium', ['8.1', '31.5', '12.6']],
  ['fan A medium', 'fan B medium', ['11.4', '38.2', '17.9']],
  ['fan A high', 'fan B high', ['15.2', '44.7', '23.4']],
  ['fan B low', 'fan B high', ['9.0', '33.1', '14.2']],
  ['fan B medium', 'fan B low', ['13.6', '41.0', '23.4']],
  // Page 1 says "At its highest speed it uses 31.7 W." too.
  ['fan B high', 'fan B low', ['18.3', '48.9', '31.7']],
])('confirms the values of %s only for their own row and column', async (row, other, values) => {
  const columns = ['air flow', 'noise', 'power']
  for (const [i, find] of values.entries())
    for (const [near, found] of [
      ...columns.map((name, at) => [`${row} ${name}`, at === i ? 'yes' : 'unclear'] as const),
      [`${other} ${columns[i]}`, 'unclear'] as const,
    ])
      expect([find, near, (await cite(`${folder}/fans-1.pdf`, { find, near })).found]).toEqual([
        find,
        near,
        found,
      ])
})

it('says when a citation is for something else than its place shows', async () => {
  const other = await openCitation({ ...citation, find: '32.4' }, { file: `${folder}/fans-1.pdf` })
  expect(other.same).toBe('no')
  expect(other.reason).toContain('The citation is for "32.4", and the place says "23.4".')
  expect(factsOf(other).at(-1)).toEqual({ good: false, text: 'Not what the citation says' })
})

/** Run the code of an example with these names in place of its imports. */
async function runs(code: string, names: Readonly<Record<string, unknown>>) {
  const Program = Object.getPrototypeOf(async () => {}).constructor
  await new Program(...Object.keys(names), code.replace(/^import .*\n/gmu, ''))(
    ...Object.values(names),
  )
}

it('runs the examples for a link and for a page', async () => {
  const printed: string[] = []
  await runs(citeLinkExample, {
    readFile: async () => json,
    console: { log: (text: string) => printed.push(text) },
  })
  expect(await readText(printed[0] ?? '')).toEqual({
    citations: [citation],
    address: 'https://purejsimage.com/demo-data/app/cite/fans-1.pdf',
  })

  const fields = {
    '#pdf': { onchange: async (_event: unknown) => {} },
    '#citation': { value: json },
    '#answer': { textContent: '' },
    '#place': { src: '' },
  }
  await runs(citeBrowserExample, {
    openCitation: openInBrowser,
    document: { querySelector: (id: keyof typeof fields) => fields[id] },
  })
  const file = new File([await readFile(`${folder}/fans-2.pdf`)], 'fans-2.pdf')
  await fields['#pdf'].onchange({ target: { files: [file] } })
  expect(fields['#answer'].textContent).toMatch(/^no: This is another file\./u)
  expect(fields['#place'].src).toMatch(/^blob:/u)
  URL.revokeObjectURL(fields['#place'].src)
})

it('runs the example of the guide', async () => {
  const guide = await readFile('docs/cite-tool.md', 'utf8')
  for (const example of [
    citeBrowserExample,
    citeLinkExample,
    citeNodeExample,
    citeNodeOutput,
    citePrompt,
    citeShellExample,
  ])
    expect(guide).toContain(`\n${example}\n`)

  const work = await mkdtemp(join(tmpdir(), 'cite-example-'))
  try {
    for (const name of ['fans-1.pdf', 'fans-2.pdf'])
      await copyFile(`${folder}/${name}`, join(work, name))
    const printed: string[] = []
    const files = {
      writeFile: (name: string, data: string | Uint8Array) => writeFile(join(work, name), data),
    }
    const inWork = {
      cite: (name: string, options: Parameters<typeof cite>[1]) => cite(join(work, name), options),
      openCitation: (made: unknown, { file }: { file: string }) =>
        openCitation(JSON.stringify(made), { file: join(work, file) }),
    }
    const console = { log: (...words: unknown[]) => printed.push(words.join(' ')) }
    await runs(citeNodeExample, { ...files, ...inWork, console })
    expect(printed.join('\n')).toBe(citeNodeOutput)
    // The sample of the page is what this example writes, except for the version that made it.
    const made = { ...JSON.parse(await readFile(join(work, 'citation.json'), 'utf8')), madeBy: '' }
    expect(made).toEqual({ ...JSON.parse(json), madeBy: '' })

    // The commands come next on the page, so the files of the script are there already.
    const cli = resolve('src/analysis/measurements/cli.ts')
    const answers = citeShellExample.split('\n').map((line) => {
      const [, , ...words] = line.match(/'[^']*'|\S+/gu) ?? []
      const args = words.map((word) => word.replaceAll("'", ''))
      const { status, stdout } = spawnSync(process.execPath, [cli, ...args], {
        cwd: work,
        encoding: 'utf8',
        timeout: 20_000,
      })
      return { status, answer: JSON.parse(stdout || '{}') }
    })
    expect(answers).toMatchObject([
      { status: 0, answer: { found: 'yes', places: [{ row: 'High' }] } },
      { status: 1, answer: { same: 'no' } },
    ])
  } finally {
    await rm(work, { recursive: true })
  }
})
