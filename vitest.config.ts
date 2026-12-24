import { configDefaults, defineConfig } from 'vitest/config'
import { selectedFiles } from './scripts/ci-files.ts'
import { TestSequencer } from './scripts/test-sequencer.ts'

// Keep saved experiment sources and agent worktrees out of repository test discovery.
const exclude = [
  ...configDefaults.exclude,
  '.tmp/**',
  'benchmark/.tmp/**',
  '.claude/**',
  'browser-tests/site/**',
]

// JPEG XL encoder searches and the wide program checks run separately from the fast suite. The
// JPEG XL files use full-size stress inputs when PUREJSIMAGE_JPEGXL_EXHAUSTIVE=1.
export const slowTests = [
  'tests/conversions-all.test.ts',
  'tests/jpegxl-artwork.test.ts',
  'tests/jpegxl-cone-selection.test.ts',
  'tests/jpegxl-dc-model.test.ts',
  'tests/jpegxl-document-patches.test.ts',
  'tests/jpegxl-encoder-memory.test.ts',
  'tests/jpegxl-grouped-search.test.ts',
  'tests/jpegxl-learned-lossless.test.ts',
  'tests/jpegxl-luma-contexts-async.test.ts',
  'tests/jpegxl-luma-contexts.test.ts',
  'tests/jpegxl-m7-lossless.test.ts',
  'tests/jpegxl-m7-vardct-encode.test.ts',
  'tests/jpegxl-opaque-color-tools.test.ts',
  'tests/program-random-all.test.ts',
]

const files = selectedFiles()
const alias = process.env.PJI_RECORD
  ? { esbuild: new URL('./scripts/ci-bundles.ts', import.meta.url).pathname }
  : {}
const setupFiles = process.env.PJI_RECORD ? ['./scripts/ci-vitest.ts'] : []

export default defineConfig({
  test: {
    sequence: { sequencer: TestSequencer },
    projects: [
      {
        resolve: { tsconfigPaths: true, alias },
        test: {
          name: 'fast',
          setupFiles,
          ...(files ? { include: [...files] } : {}),
          exclude: [...exclude, ...slowTests],
          // A full parallel run makes some 1.6 s tests take over 5 s, Vitest's default limit.
          testTimeout: 20_000,
        },
      },
      {
        resolve: { alias },
        test: {
          name: 'slow',
          setupFiles,
          include: files ? slowTests.filter((file) => files.has(file)) : slowTests,
          exclude,
        },
      },
    ],
  },
})
