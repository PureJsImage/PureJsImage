import { globSync, readdirSync, readFileSync } from 'node:fs'
import { posix, relative } from 'node:path'
import { format } from 'node:util'
import { describe, expect, it } from 'vitest'
import manifestJson from '../capabilities/manifest.json' with { type: 'json' }
import { withFullLinks } from '../docs-astro/src/data/docs/markdown.ts'
import { llms } from '../docs-astro/src/data/llms.ts'
import { parseCapabilityManifest } from '../scripts/capability-manifest.ts'
import { anchors, guidePrograms, relativeLinks } from '../scripts/package-guides.ts'
import { packedFiles, packedManifest } from '../scripts/stage-package.ts'
import { describeBlocks } from '../src/blocks/index.ts'
import type { ConvertRecipe } from '../src/convert/recipe.ts'
import type { ConversionCheck } from '../src/convert/types.ts'
import type { ImageErrorCode } from '../src/errors.ts'
import { extract, inspect, readPoint } from '../src/inspect/node.ts'
import type { ChangeCode } from '../src/programs/types.ts'

const text = Object.fromEntries(
  Object.entries(packedFiles).map(([name, source]) => [name, readFileSync(source, 'utf8')]),
)
const markdown = Object.keys(text).filter((name) => name.endsWith('.md'))
const guides = markdown.filter((name) => !name.startsWith('skills/'))
const bytes = (value = '') => Buffer.byteLength(value)

it('shows guides on the website whose links work there too', () => {
  // The page of blocks.md changes its own links.
  const shown = globSync('docs-astro/src/pages/**/*.md.ts').flatMap((page) => {
    const source = readFileSync(page, 'utf8')
    return [...source.matchAll(/ '[./]+(docs\/[a-z-]+\.md)\?raw'/gu)].map(([, path = '']) => ({
      path,
      guide: source.includes('withFullLinks(')
        ? withFullLinks(readFileSync(path, 'utf8'))
        : readFileSync(path, 'utf8'),
    }))
  })
  const paths = shown.map(({ path }) => path)
  expect(paths).toEqual(expect.arrayContaining(['docs/image-inspector.md', 'docs/evidence.md']))
  for (const { path, guide } of shown.filter(({ path }) => path !== 'docs/blocks.md'))
    for (const link of relativeLinks(guide)) expect(link, path).toMatch(/^[/#]/u)
})

describe('packed guides', () => {
  it('stay small enough to read in one go', async () => {
    const limits: Record<string, number> = {
      'AGENTS.md': 3,
      'CLAUDE.md': 3,
      // For people: tables, charts and links. Agents start at AGENTS.md.
      'README.md': 46,
      'docs/block-reference.md': 20,
      'docs/blocks.md': 10,
      'docs/cite.md': 10,
      'docs/compare.md': 6,
      'docs/convert.md': 10,
      'docs/evidence.md': 10,
      'docs/find-copies.md': 11,
      'docs/image-memory.md': 10,
      'docs/index.md': 13.5,
      'docs/inspect.md': 10,
      'docs/locate.md': 8,
      'docs/main-picture.md': 3,
      'docs/pdf-pages.md': 6,
      'docs/tables.md': 6,
      'docs/uploads.md': 9,
      'docs/view.md': 7,
    }
    expect(guides.toSorted()).toEqual(Object.keys(limits))
    for (const [name, limit] of Object.entries(limits))
      expect(bytes(text[name]), name).toBeLessThanOrEqual(limit * 1024)
    expect(bytes(await packedManifest())).toBeLessThanOrEqual(15 * 1024)
    expect(bytes(llms)).toBeLessThanOrEqual(8 * 1024)
    expect(text['CLAUDE.md']).toBe(text['AGENTS.md'])
  })

  it('name each reader in the index, and in the agent notes only formats that it has', () => {
    const index = text['docs/index.md'] ?? ''
    const listed = new Set(Array.from(index.matchAll(/^- ([a-z0-9-]+)/gmu), ([, id]) => id))
    for (const { packageExport } of parseCapabilityManifest(manifestJson).scientificReaders)
      expect.soft([...listed]).toContain(packageExport.split('/').at(-1))
    // Agents search these notes for the name of their file format.
    const [, names = ''] = /formats:\n([^[]+)and \[/u.exec(text['AGENTS.md'] ?? '') ?? []
    const formats = names.split(/,\s+/u).filter((name) => name.trim())
    expect(formats.length).toBeGreaterThan(30)
    for (const name of formats)
      expect.soft(index.toLowerCase()).toContain(name.trim().toLowerCase())
  })

  it('link only to files and headings inside the package', () => {
    const missing: string[] = []
    for (const guide of markdown) {
      for (const link of relativeLinks(text[guide] ?? '')) {
        const [path = '', heading] = link.split('#')
        const target = path ? posix.join(posix.dirname(guide), path) : guide
        const markdown = text[target]
        if (markdown === undefined || (heading && !anchors(markdown).has(heading)))
          missing.push(`${guide}: ${link}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('carry every skill, with the name of its folder and a description', () => {
    const files = readdirSync('npm/skills', { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => posix.join('skills', relative('npm/skills', entry.parentPath), entry.name))
    expect(files.toSorted()).toEqual(
      markdown.filter((name) => name.startsWith('skills/')).toSorted(),
    )
    const skills = files.filter((name) => name.endsWith('/SKILL.md'))
    expect(skills).toHaveLength(3)
    for (const name of skills)
      expect(text[name]).toMatch(
        new RegExp(
          `^---\\nname: ${posix.basename(posix.dirname(name))}\\ndescription: .+\\n---\\n`,
          'u',
        ),
      )
  })

  it('has a sample of the skills that prints what it promises', async () => {
    const guide = text['skills/image-processing-with-purejsimage/references/samples.md'] ?? ''
    const [sample] = guidePrograms('samples', guide)
    const file = 'docs-astro/public/demo-data/scientific/hela/hela-z.gsf'
    const body = sample?.code.replace(/^import .*$/gmu, '').replace('hela-z.gsf', file)
    const lines: string[] = []
    const console = { log: (...values: unknown[]) => lines.push(format(...values)) }
    const run = new Function(
      'inspect, readPoint, extract, writeFile, console',
      `return (async () => {${body}})()`,
    )
    await run(inspect, readPoint, extract, async () => {}, console)
    expect(sample?.output).toHaveLength(1)
    expect(lines).toEqual([expect.stringMatching(/^-?[\d.e-]+ m$/u), ...(sample?.output ?? [])])
  })

  it('show AGENTS.md in a first look that is cut to 10,000 characters', async () => {
    const readme = (text['README.md'] ?? '').split('\n').slice(0, 60).join('\n')
    const manifest = await packedManifest()
    // An agent prints these in any order. The start or the end of the output can be missing.
    for (const names of [Object.keys(packedFiles), []]) {
      const list = ['package.json', 'dist', ...names].join('\n')
      for (const parts of [
        [manifest, list, readme],
        [list, manifest, readme],
        [readme, list, manifest],
      ])
        expect(parts.join('\n').slice(0, 10_000)).toContain('AGENTS.md')
    }
    expect(readme).toContain('AGENTS.md')
    expect(manifest.split('\n').slice(0, 6).join('\n')).toContain('AGENTS.md')
  })

  it('lists each change, verification check and error once in the upload guide', () => {
    function table(section: string, expected: Record<string, true>) {
      const body = text['docs/uploads.md']?.split(`## ${section}\n`)[1]?.split('\n## ')[0] ?? ''
      const codes = Array.from(body.matchAll(/^\| `(\w+)` \|/gmu), ([, code]) => code)
      expect(codes.sort(), section).toEqual(Object.keys(expected).sort())
    }
    table('Changes', {
      RESIZED: true,
      LOSSY_ENCODING: true,
      COLOR_CONVERTED: true,
      HDR_TO_SDR: true,
      MOTION_DROPPED: true,
      AUDIO_DROPPED: true,
      TIMING_ROUNDED: true,
      LAYERS_MERGED: true,
      TYPE_MISMATCH: true,
      TURNED: true,
      METADATA_DROPPED: true,
      METADATA_NOT_CHECKED: true,
      ALPHA_FLATTENED: true,
      VALUES_TO_COLORS: true,
      PRECISION_REDUCED: true,
      LEVEL_USED: true,
      FRAMES_DROPPED: true,
      DATASETS_DROPPED: true,
      PLANES_DROPPED: true,
      PICTURES_DROPPED: true,
      PARTS_NOT_DRAWN: true,
      UNITS_DROPPED: true,
      POSITION_DROPPED: true,
      QUALITY_CHOSEN: true,
      BLANK_OUTPUT: true,
      VALUES_SCALED: true,
      VALUES_CLIPPED: true,
      MISSING_SAMPLES: true,
      SOURCE_SHORTENED: true,
    } satisfies Record<ChangeCode, true>)
    table('Verify the result', {
      format: true,
      size: true,
      bytes: true,
      frames: true,
      orientation: true,
      alpha: true,
      metadata: true,
      color: true,
      decodes: true,
    } satisfies Record<ConversionCheck['name'], true>)
    table('Errors', {
      INVALID_INPUT: true,
      TRUNCATED_INPUT: true,
      LIMIT_EXCEEDED: true,
      UNSUPPORTED_FORMAT: true,
      UNSUPPORTED_OPERATION: true,
      CHOOSE_DATASET: true,
      CHOOSE_PLANE: true,
      CHOOSE_COMPONENT: true,
      CHOOSE_READER: true,
      NOT_AN_IMAGE: true,
      EXPECT_FAILED: true,
      VERIFICATION_FAILED: true,
      WORDS_FAILED: true,
    } satisfies Record<ImageErrorCode, true>)
  })

  it('lists every block and recipe field', () => {
    const blocks = text['docs/blocks.md']?.split('## Blocks')[1]?.split('## Results')[0]
    for (const { name } of describeBlocks()) expect.soft(blocks).toContain(`\`${name}\``)
    const fields = {
      version: 1,
      format: 1,
      accept: 1,
      width: 1,
      height: 1,
      fit: 1,
      maxPixels: 1,
      region: 1,
      dataset: 1,
      page: 1,
      axes: 1,
      at: 1,
      kind: 1,
      stored: 1,
      tolerantDecoding: 1,
      metadata: 1,
      color: 1,
      channel: 1,
      frame: 1,
      component: 1,
      range: 1,
      palette: 1,
      background: 1,
      quality: 1,
      lossless: 1,
      maxBytes: 1,
      maxBase64Bytes: 1,
      choose: 1,
    } satisfies Record<keyof ConvertRecipe, number>
    const recipe = text['docs/index.md']?.split('Recipe: ')[1]?.split('.')[0]?.split(' ')
    expect(recipe?.toSorted()).toEqual(Object.keys(fields).toSorted())
  })

  it('names the units at smaller levels and what happens to missing values', () => {
    const blocks = text['docs/blocks.md']?.replaceAll(/\s+/gu, ' ')
    expect.soft(blocks).toMatch(/region.{0,90}full-resolution pixels/u)
    expect.soft(blocks).toMatch(/sigma.{0,90}full-resolution pixels/u)
    expect
      .soft(text['docs/block-reference.md'])
      .toMatch(/threshold.*missing samples into background/u)
    expect.soft(text['docs/convert.md']).toContain('omit `program`')
    expect.soft(text['docs/inspect.md']).toContain('path does not exist')
    expect.soft(text['docs/inspect.md']).toContain('[`toRaw()`](index.md#convert)')
  })

  it('open with a complete program', () => {
    const listings = ['README.md', 'docs/index.md']
    for (const guide of guides.filter((name) => !listings.includes(name))) {
      const [first] = guidePrograms(guide, text[guide] ?? '')
      expect(first?.code, guide).toMatch(/^import .+ from 'purejsimage/mu)
    }
  })

  it('keep one short example in the README, which links to the others', () => {
    const readme = text['README.md'] ?? ''
    const programs = guidePrograms('README.md', readme)
    expect(programs).toHaveLength(1)
    expect(programs[0]?.code).toContain("import { convert } from 'purejsimage'")
    for (const guide of ['convert', 'inspect', 'blocks', 'index'])
      expect(readme).toContain(`](docs/${guide}.md)`)
  })

  it('describe HEIC as experimental and separate from the MIT license', () => {
    for (const guide of ['README.md', 'docs/convert.md', 'docs/uploads.md', 'docs/main-picture.md'])
      expect(text[guide]?.replaceAll(/\s+/gu, ' '), guide).toMatch(
        /HEIC is experimental.+MIT license.+patent rights/u,
      )
  })
})

describe('guide examples', () => {
  it('joins continued blocks and reads the promised output', () => {
    const markdown =
      '```js\nconst a = 1\nconsole.log(a) // 1\n```\n\n```js continued\nconsole.log(a + 1) // 2\n```\n\n```text printed\n1\n2\n```\n\n```json\n{}\n```\n'
    expect(guidePrograms('x.md', markdown)).toEqual([
      {
        name: 'x.md example 1',
        language: 'js',
        code: 'const a = 1\nconsole.log(a) // 1\nconsole.log(a + 1) // 2\n',
        output: ['1', '2', '1', '2'],
      },
    ])
  })
})
