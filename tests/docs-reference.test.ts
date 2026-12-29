import { createHash } from 'node:crypto'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { linksFor, methodById, methods, pages } from '../docs-astro/src/data/docs/catalog.ts'
import { pageMarkdown, reference } from '../docs-astro/src/data/docs/markdown.ts'
import {
  docsVersion,
  previousVersion,
  previousVersions,
} from '../docs-astro/src/data/docs/version.ts'
import { llms, llmsFull } from '../docs-astro/src/data/llms.ts'
import { measurementGuideForReader } from '../docs-astro/src/data/measurement-guides.ts'
import { GET as searchIndex } from '../docs-astro/src/pages/search.json.ts'
import { compare } from '../src/blocks/compare/block.ts'
import type {
  ConversionCheck,
  ConvertManyPlan,
  ConvertPixels,
  ConvertStrategy,
  ManagedMemory,
  SourceDescription,
  SourcePicture,
} from '../src/convert/types.ts'
import type { Options as BrowserCopiesOptions } from '../src/copies/browser.ts'
import {
  type CopyFile,
  type CopyLink,
  type CopyReport,
  entryLimit,
  type Place,
} from '../src/copies/types.ts'
import type { ImageErrorDetails } from '../src/errors.ts'
import type { SelectionOptions } from '../src/inspect/selection.ts'
import type { LocateOptions } from '../src/locate/input.ts'
import type { Location } from '../src/locate/match.ts'
import type { Change } from '../src/programs/types.ts'
import type { ToolsOptions } from '../src/tools.ts'
import type { OpenView, OpenViewOptions, TilesOptions, ViewPicture } from '../src/view/open-view.ts'

// The compiler asks for a new name here when a type gets one, and the test asks for its text.
const keys = <T>(all: Record<keyof T, true>) => Object.keys(all)
const inspection = {
  name: true,
  companions: true,
  reader: true,
  limits: true,
  signal: true,
  dataset: true,
  page: true,
} as const
const selection = keys<SelectionOptions>({
  ...inspection,
  axes: true,
  at: true,
  level: true,
  frame: true,
  channel: true,
  component: true,
  stored: true,
  tolerantDecoding: true,
  kind: true,
  region: true,
})
const link = {
  foundBy: true,
  kind: true,
  reason: true,
  corners: true,
  scale: true,
  turn: true,
  mirrored: true,
  inverted: true,
  same: true,
  share: true,
} as const
const documented: Record<string, { parameters: string[]; fields?: string[] }> = {
  convert: {
    parameters: [
      'metadata',
      'color',
      'describe',
      'verify',
      'maxManagedBytes',
      'memoryBudget',
      'inputBytes',
      ...keys<ConvertPixels>({
        width: true,
        height: true,
        data: true,
        format: true,
        stride: true,
        alpha: true,
        colorSpace: true,
      }),
    ],
    fields: [
      ...keys<SourceDescription>({
        format: true,
        mimeType: true,
        bytes: true,
        width: true,
        height: true,
        stored: true,
        orientation: true,
        kind: true,
        frames: true,
        pages: true,
        hasAlpha: true,
        bitDepth: true,
        color: true,
        pictures: true,
        morePictures: true,
        parts: true,
        metadata: true,
        unchecked: true,
        declared: true,
      }),
      ...keys<SourcePicture>({
        role: true,
        width: true,
        height: true,
        range: true,
        dataset: true,
        frame: true,
      }),
      ...keys<Change>({
        code: true,
        message: true,
        loss: true,
        from: true,
        to: true,
        because: true,
        possible: true,
      }),
      ...keys<ConversionCheck>({ name: true, ok: true, expected: true, actual: true }),
    ],
  },
  'explain-convert-many': {
    parameters: ['recipes', 'maxManagedBytes', 'memoryBudget'],
    fields: [
      ...keys<ConvertManyPlan>({ outputs: true, managedMemory: true, strategy: true }),
      ...keys<ConvertStrategy>({ passes: true, repeat: true, reason: true }),
      ...keys<ConvertStrategy['passes'][number]>({
        outputs: true,
        scaleDenominators: true,
        retained: true,
        purpose: true,
      }),
      ...keys<ManagedMemory>({
        status: true,
        destination: true,
        maxBytes: true,
        requiredBytes: true,
        countedBytes: true,
        buffers: true,
        reason: true,
      }),
    ],
  },
  locate: {
    parameters: [
      ...keys<LocateOptions<unknown>>({
        in: true,
        part: true,
        whole: true,
        sheet: true,
        signal: true,
      }),
      ...selection,
    ],
    fields: keys<Location>({
      answer: true,
      reason: true,
      kind: true,
      corners: true,
      turn: true,
      mirrored: true,
      scale: true,
      inverted: true,
      inside: true,
      same: true,
      share: true,
      regions: true,
      matrix: true,
      toWhole: true,
      toPart: true,
    }),
  },
  'find-copies': {
    parameters: keys<BrowserCopiesOptions>({
      of: true,
      index: true,
      maxChecks: true,
      maxEntriesPerFile: true,
      onProgress: true,
      sheet: true,
      signal: true,
    }),
    fields: [
      ...keys<CopyReport & { index: unknown }>({
        groups: true,
        places: true,
        links: true,
        files: true,
        failed: true,
        truncated: true,
        unchecked: true,
        notes: true,
        reused: true,
        index: true,
        sheet: true,
      }),
      ...keys<Place>({ ...link, picture: true, page: true, region: true, box: true }),
      ...keys<CopyLink>({ ...link, from: true, to: true }),
      ...keys<CopyFile>({
        name: true,
        picture: true,
        page: true,
        region: true,
        width: true,
        height: true,
        format: true,
        byteLength: true,
        reduced: true,
        jpegQuality: true,
        exifDate: true,
        originalDate: true,
        imageNumber: true,
        note: true,
      }),
    ],
  },
  compare: { parameters: Object.keys(compare.parameters) },
  'open-view': {
    parameters: keys<OpenViewOptions>({
      ...inspection,
      for: true,
      maxEdge: true,
      maxTokens: true,
      range: true,
      background: true,
      component: true,
      axes: true,
      at: true,
      channel: true,
      frame: true,
      kind: true,
      stored: true,
      tolerantDecoding: true,
      store: true,
    }),
    fields: [
      ...keys<OpenView>({
        width: true,
        height: true,
        overview: true,
        hidden: true,
        fullSizeEdge: true,
        notes: true,
        zoom: true,
        tiles: true,
        toFile: true,
        fromFile: true,
        close: true,
      }),
      ...keys<TilesOptions>({ maxTiles: true }),
      ...keys<ViewPicture>({
        bytes: true,
        mimeType: true,
        width: true,
        height: true,
        tokens: true,
        region: true,
        scale: true,
        shows: true,
        hidden: true,
        position: true,
        range: true,
        unit: true,
        background: true,
        toFile: true,
        fromFile: true,
      }),
    ],
  },
  ...Object.fromEntries(
    ['tools', 'convert', 'inspect', 'locate', 'open-view', 'find-copies'].map((name) => [
      `create-${name}`,
      { parameters: keys<ToolsOptions>({ codecs: true, readers: true }) },
    ]),
  ),
}

describe('documentation index', () => {
  it('offers a dedicated page for every method in the single-page API', () => {
    const api = readFileSync('docs-astro/src/pages/api.astro', 'utf8')
    const ids = Array.from(api.matchAll(/<ApiMethod\s+id="([^"]+)">/gu), (match) => match[1])
    expect(ids.sort()).toEqual(
      [...methods.map((m) => m.id), 'crop-options', 'rotate-options', 'resize-options'].sort(),
    )
  })

  it('names every option and every field of the result of the newest functions', () => {
    for (const [id, { parameters, fields = [] }] of Object.entries(documented)) {
      const method = methodById(id)
      const missing = (names: string[], text: string) =>
        names.filter((name) => !new RegExp(`\\b${name}\\b`, 'u').test(text))
      const text = (items: readonly { name: string; type: string; description: string }[] = []) =>
        items.map(({ name, type, description }) => `${name} ${type} ${description}`).join('\n')
      expect(missing(parameters, text(method.parameters)), `options of ${id}`).toEqual([])
      expect(missing(fields, text(method.fields)), `result of ${id}`).toEqual([])
      const page = pages.find(({ data }) => data === method)
      if (!page) throw new Error(`Missing ${id} page`)
      for (const { name } of method.fields ?? []) expect(pageMarkdown(page)).toContain(name)
    }
  })

  it('names every rejected upload kind in the conversion reference', () => {
    const kinds = {
      empty: true,
      text: true,
      html: true,
      svg: true,
      archive: true,
      compound: true,
      audio: true,
      video: true,
      media: true,
      unknown: true,
    } satisfies Record<NonNullable<ImageErrorDetails['input']>, true>
    const advice = methodById('convert').pitfall
    for (const kind of Object.keys(kinds)) expect(advice).toMatch(new RegExp(`\\b${kind}\\b`, 'u'))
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
      // An offline install needs the version with its hash. sandbox-install.test.ts compares them.
      { exclude: ['**/node_modules/**', 'docs/offline-install.md'] },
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

  it('names the same script sizes in the reference and in the guide', () => {
    const guide = readFileSync('docs/browser-support.md', 'utf8')
    const rows = [...guide.matchAll(/^\| `(create\w+)` for `\w+` \| (\d+ KB) \| (\d+ KB) \|/gmu)]
    expect(rows).toHaveLength(5)
    for (const [, name, minified, gzip] of rows)
      expect(methods.find((method) => method.name === name)?.memory, name).toContain(
        `the script is ${minified}, or ${gzip} with gzip`,
      )
  })
  it('states the default limit of findCopies in every guide', () => {
    const limit = entryLimit({})
    const option = methodById('find-copies').parameters?.find(
      (p) => p.name === 'options.maxEntriesPerFile',
    )
    expect(option?.default).toBe(String(limit))
    expect(readFileSync('docs/find-copies.md', 'utf8')).toContain(`up to ${limit} entries per file`)
    const tool = readFileSync('docs/copies-tool.md', 'utf8')
    expect(Array.from(tool.matchAll(/up to ([\d,]+) pictures/g), (m) => m[1])).toEqual([
      limit.toLocaleString('en-US'),
      limit.toLocaleString('en-US'),
    ])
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
