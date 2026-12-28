import { describe, expect, it } from 'vitest'
import geoManifest from '../capabilities/geo-manifest.json' with { type: 'json' }
import manifest from '../capabilities/manifest.json' with { type: 'json' }
import packageJson from '../package.json' with { type: 'json' }
import {
  builtFiles,
  type ExportTarget,
  type PackageExports,
  publicPaths,
  resolveExport,
} from '../scripts/package-exports.ts'
import published from './fixtures/package-exports-0.28.json' with { type: 'json' }

const exports: PackageExports = packageJson.exports

// The published list writes a plain path as one file, such as "codec-entries/jpeg.js".
const before: PackageExports = Object.fromEntries(
  Object.entries(published).map(([path, target]): [string, ExportTarget] => [
    path,
    typeof target === 'string'
      ? { types: target.replace(/\.js$/u, '.d.ts'), default: target }
      : Object.fromEntries(Object.entries(target)),
  ]),
)

const conditions = ['browser', 'node', 'import', 'types']
const everySet = Array.from({ length: 2 ** conditions.length }, (_, bits) =>
  conditions.filter((_, i) => bits & (1 << i)),
)

/** TypeScript reads `x.d.ts` when a target names `x.js`. */
const typed = (file: string | undefined, set: readonly string[]) =>
  set.includes('types') ? file?.replace(/\.js$/u, '.d.ts') : file

/** One import path for both runtimes. Node.js gets the version that also opens file paths. */
const oneImport = [
  './inspect',
  './convert',
  './collect',
  './blocks',
  './pdf-pages',
  './cite',
  './cite/pdf',
  './changes',
]

describe('package exports', () => {
  it('leads each of the 257 paths of 0.28.0 to the same file and types', () => {
    expect(Object.keys(before)).toHaveLength(257)
    for (const path of Object.keys(before)) {
      for (const set of everySet) {
        if (oneImport.includes(path) && (set.includes('node') || set.includes('types'))) continue
        const expected = typed(resolveExport(before, path, set), set)
        const actual = typed(resolveExport(exports, path, set)?.replace('./dist/', ''), set)
        expect(actual, `${path} with ${set.join(', ') || 'no condition'}`).toBe(expected)
      }
    }
  })

  it('opens file paths from the same import in Node.js', () => {
    for (const path of oneImport) {
      for (const set of everySet.filter((set) => set.includes('node'))) {
        const file = `./dist${path.slice(1)}/node.js`
        expect(
          typed(resolveExport(exports, path, set), set),
          `${path} with ${set.join(', ')}`,
        ).toBe(typed(file, set))
      }
      expect(resolveExport(exports, path, ['browser', 'import'])).toBe(
        `./dist${path.slice(1)}/index.js`,
      )
      expect(resolveExport(exports, path, ['workerd', 'import'])).toBe(
        `./dist${path.slice(1)}/index.js`,
      )
      expect(typed(resolveExport(exports, path, ['browser', 'types', 'import']), ['types'])).toBe(
        `./dist${path.slice(1)}/index.d.ts`,
      )
      expect(resolveExport(exports, path, ['types', 'import'])).toBe(
        `./dist${path.slice(1)}/node.d.ts`,
      )
    }
  })

  it('exposes no internal file through a pattern', () => {
    const documented = [
      ...Object.keys(published),
      ...Object.keys(exports).filter((key) => !key.includes('*') && exports[key] !== null),
      ...manifest.scientificReaders.map((reader) => reader.packageExport),
      ...manifest.codecs.map((codec) => `./codecs/${codec.packageFormat}`),
      ...geoManifest.formats.map((format) => format.publicEntry),
    ].map((path) => path.replace(/^purejsimage/u, '.'))
    const undocumented = publicPaths(exports, builtFiles()).filter(
      (path) => !documented.includes(path),
    )
    // For an internal helper, add `"<path>": null` to the exports in package.json.
    // A new reader or codec belongs in its capability manifest.
    expect(undocumented).toEqual([])
  })

  it('keeps private paths private', () => {
    for (const path of [
      './image-core',
      './tiff/types',
      './zarr/core',
      './codecs',
      './codecs/',
      './scientific/readers/shared',
      './geo/readers/shared',
      './geo/readers/index',
      './geo/readers/world-file-node',
      './geo/readers/geozarr/cloud-grids',
      './geo/readers/geotiff/parser',
      './geo/conventions/geozarr/proj',
      './accelerators/wasm/avif-grid',
    ]) {
      expect(builtFiles().has(resolveExport(exports, path) ?? ''), path).toBe(false)
    }
  })
})
