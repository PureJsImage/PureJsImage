import { createHash } from 'node:crypto'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { linksFor, methods, pages } from '../docs-astro/src/data/docs/catalog.ts'
import { pageMarkdown, reference } from '../docs-astro/src/data/docs/markdown.ts'
import {
  docsVersion,
  previousVersion,
  previousVersions,
} from '../docs-astro/src/data/docs/version.ts'
import { llms, llmsFull } from '../docs-astro/src/data/llms.ts'
import { measurementGuideForReader } from '../docs-astro/src/data/measurement-guides.ts'
import { GET as searchIndex } from '../docs-astro/src/pages/search.json.ts'

describe('documentation index', () => {
  it('offers a dedicated page for every method in the single-page API', () => {
    const api = readFileSync('docs-astro/src/pages/api.astro', 'utf8')
    const ids = Array.from(api.matchAll(/<ApiMethod\s+id="([^"]+)">/gu), (match) => match[1])
    expect(ids.sort()).toEqual(
      [...methods.map((m) => m.id), 'crop-options', 'rotate-options', 'resize-options'].sort(),
    )
  })

  it('preserves examples, related methods and stable destinations in Markdown', () => {
    expect(new Set(pages.map((p) => p.markdown)).size).toBe(pages.length)
    expect(new Set(pages.map((p) => p.path)).size).toBe(pages.length)
    for (const page of pages) {
      const { data, path, title } = page
      const text = pageMarkdown(page)
      expect(text).toContain(`# ${title}\n`)
      expect(text).toContain(`https://purejsimage.com${path}`)
      for (const { href } of linksFor(data)) expect(text).toContain(href)
      if ('sections' in data) {
        for (const section of data.sections) {
          if (section.code) expect(text).toContain(section.code.trim())
        }
      } else {
        expect(text).toContain(data.example.trim())
        expect(text).toContain(data.signature)
        expect(text).toContain(data.expected)
        expect(existsSync(data.source), data.source).toBe(true)
        expect(new Set(data.parameters.map((p) => p.name)).size).toBe(data.parameters.length)
      }
    }
  })

  it('includes the editing and encoding options in the versioned reference', () => {
    const published = reference(true)
    expect(published.optionNotes.resize).toContain('clamp')
    expect(published).not.toHaveProperty('unreleasedOptions')
    expect(published.packageGuide).toBe(`https://unpkg.com/purejsimage@${docsVersion}/AGENTS.md`)
    expect(published.methods.map((entry) => entry.name)).toContain('create')
    expect(published.methods.map((entry) => entry.name)).toContain('readScientificValue')
    for (const [id, feature] of [
      ['open', 'frameRange'],
      ['rasterize-svg', 'fontStack'],
      ['avif', "lossless: 'rgb'"],
    ] as const) {
      const page = pages.find((item) => item.data.id === id)
      if (!page) throw new Error(`Missing ${id} method`)
      expect(pageMarkdown(page)).toContain(feature)
      expect(pageMarkdown(page, true)).toContain(feature)
      expect(published.optionNotes[id]).toContain(feature)
    }
  })

  it('keeps earlier downloads byte for byte identical to the published reference', () => {
    const saved = globSync('*/*', { cwd: 'docs-astro/public/docs/v' }).sort()
    expect(saved).toEqual(
      Object.entries(previousVersions)
        .flatMap(([version, files]) => Object.keys(files).map((name) => join(version, name)))
        .sort(),
    )
    for (const [version, files] of Object.entries(previousVersions)) {
      expect(version).not.toBe(docsVersion)
      expect(Object.keys(files).sort()).toEqual(['api.md', 'index.json'])
      for (const [name, digest] of Object.entries(files)) {
        const bytes = readFileSync(`docs-astro/public/docs/v/${version}/${name}`)
        expect(createHash('sha256').update(bytes).digest('hex'), `${version}/${name}`).toBe(digest)
      }
    }
  })

  it('takes the current version from package.json instead of repeating it', () => {
    const repeated = globSync(
      ['README.md', 'npm/*.md', 'docs/**/*.md', 'docs-astro/src/**/*.{astro,ts,txt}'],
      { exclude: ['**/node_modules/**'] },
    ).filter((path) => {
      const text = readFileSync(path, 'utf8')
      return [
        `purejsimage@${docsVersion}`,
        `purejsimage-${docsVersion}.tgz`,
        `/docs/v/${docsVersion}/`,
        `/v${docsVersion}/`,
      ].some((pin) => text.includes(pin))
    })
    expect(repeated).toEqual([])
    expect(llms).toContain(`purejsimage@${docsVersion}/`)
    expect(llms).not.toContain('{{')
    expect(llmsFull).not.toContain('{{')
  })

  it('links published measurement guides from search and both current references', async () => {
    const { measurementGuides } = reference()
    expect(reference(true).measurementGuides).toEqual(measurementGuides)
    const previous: unknown = JSON.parse(
      readFileSync(`docs-astro/public/docs/v/${previousVersion}/index.json`, 'utf8'),
    )
    expect(previous).toMatchObject({ version: previousVersion })
    expect(new Set(measurementGuides.map(({ href }) => href)).size).toBe(15)
    const search: unknown = await searchIndex().json()
    for (const { title, description, href, markdown, version } of measurementGuides) {
      expect(version).toBe(docsVersion)
      expect(description.length).toBeGreaterThan(0)
      expect(description.length).toBeLessThan(160)
      expect(markdown).toBe(`${href}index.md`)
      expect(llms).toContain(`https://purejsimage.com${markdown}`)
      expect(search).toContainEqual(
        expect.objectContaining({ title: `${title} (${docsVersion})`, href, markdown }),
      )
    }
  })

  it('connects each scientific format card to a compatible example', () => {
    for (const [reader, slug] of Object.entries({
      wdf: 'raman',
      bcf: 'eds',
      edax: 'edax',
      'mla-xpoints': 'mla-xpoints',
      envi: 'spectral-windows',
      hdf5: 'hdf5',
      hspy: 'hdf5',
      delmic: 'hdf5',
      tofwerk: 'tofwerk',
      eiger: 'hdf5',
      lif: 'ome-zarr-writing',
      'ome-zarr': 'ome-zarr-writing',
    })) {
      expect(measurementGuideForReader(`purejsimage/${reader}`)?.href).toBe(`/scientific/${slug}/`)
    }
    expect(measurementGuideForReader('purejsimage/ome-tiff')).toBeUndefined()
  })

  it('separates source-only methods from the published reference', () => {
    const index = reference()
    const published = reference(true)
    expect(index.methods).toHaveLength(methods.length)
    expect(published.methods).toEqual(
      index.methods.filter((entry) => entry.version === docsVersion),
    )
    expect(published.methods.length).toBeGreaterThan(0)
    for (const entry of published.methods) expect(entry.source).toContain(`/blob/v${docsVersion}/`)
    for (const page of pages) {
      if ('unreleased' in page.data && page.data.unreleased) {
        expect(pageMarkdown(page)).toContain('Unreleased')
        expect(published.methods.some((entry) => entry.href === page.path)).toBe(false)
      }
    }
  })
})
