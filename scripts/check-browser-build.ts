import { build } from 'esbuild'
import { assertGeoShowcaseSourceInputs, geoShowcaseSourceAliases } from './geo-showcase-build.ts'

const result = await build({
  bundle: true,
  format: 'esm',
  logLevel: 'silent',
  metafile: true,
  platform: 'browser',
  stdin: {
    contents: `
      import { createImageLibrary } from './src/browser.ts'
      import { allCodecs } from './src/codec-entries/all.ts'
      export const images = createImageLibrary(allCodecs)
    `,
    loader: 'ts',
    resolveDir: process.cwd(),
  },
  write: false,
})

const output = result.outputFiles[0]?.text
if (!output) throw new Error('Browser bundle did not produce JavaScript output')

for (const [input, metadata] of Object.entries(result.metafile.inputs)) {
  for (const imported of metadata.imports) {
    if (imported.path.startsWith('node:')) {
      throw new Error(`Browser bundle input ${input} contains Node built-in ${imported.path}`)
    }
  }
}
if (output.includes('from"node:') || output.includes("from'node:")) {
  throw new Error('Browser bundle contains a Node built-in import')
}
// The root functions, such as inspect, name other parts of the library in dynamic imports. An app
// that never calls them must not receive that code.
const bundled = Object.values(result.metafile.outputs).flatMap(({ inputs }) =>
  Object.entries(inputs)
    .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
    .map(([input]) => input),
)
if (bundled.length < 50) throw new Error('Default browser bundle lists too few inputs')

if (bundled.some((input) => input.includes('jpegxl-lab-codec/'))) {
  throw new Error('Default browser bundle contains the JPEG XL decision replay writer')
}
if (
  bundled.some(
    (input) => input.includes('/accelerators/') || input.includes('/accelerator-entries/'),
  )
) {
  throw new Error('Default browser bundle contains an optional accelerator')
}
if (
  bundled.some(
    (input) =>
      /\/codecs\/he(?:if|vc)(?:-[\w-]+)?\.ts$/.test(input) ||
      input.endsWith('/codec-entries/experimental/heic.ts'),
  )
) {
  throw new Error('Default browser bundle contains experimental HEIF/HEIC')
}
if (
  bundled.some(
    (input) =>
      input.includes('/operations/') ||
      input.includes('/analysis/') ||
      input.includes('/extensions/'),
  )
) {
  throw new Error('Default browser bundle installs application-platform infrastructure')
}
if (bundled.some((input) => input.includes('/hdr/'))) {
  throw new Error('Default browser bundle contains the opt-in HDR entry')
}

for (const input of bundled) {
  if (
    /^src\/(text\/|svg\/|placeholder\.ts|similarity\.ts|streams\.ts|drawing\.ts|jpeg-metadata\.ts|photo-metadata\.ts|output\.ts|statistics\.ts|geometry\.ts|filters\.ts|rgba\.ts|codecs\/png-frames\.ts)/.test(
      input,
    )
  )
    throw new Error(`Default browser bundle contains the optional helper ${input}`)
}

const optional = await build({
  metafile: true,
  entryPoints: [
    'src/text/index.ts',
    'src/svg/index.ts',
    'src/changes/index.ts',
    'src/cite/index.ts',
    'src/cite/pdf/index.ts',
    'src/collect/index.ts',
    'src/command/index.ts',
    'src/pdf-pages/index.ts',
    'src/placeholder.ts',
    'src/similarity.ts',
    'src/output.ts',
    'src/jpeg-metadata.ts',
    'src/photo-metadata.ts',
    'src/drawing.ts',
    'src/streams.ts',
    'src/statistics.ts',
    'src/geometry.ts',
    'src/filters.ts',
    'src/rgba.ts',
    'src/browser-apng.ts',
  ],
  outbase: 'src',
  outdir: 'dist',
  bundle: true,
  platform: 'browser',
  write: false,
})

const pdf = optional.metafile.outputs['dist/cite/pdf/index.js']
if (!pdf) throw new Error('Missing PDF citation bundle')
for (const [input, { bytesInOutput }] of Object.entries(pdf.inputs)) {
  if (bytesInOutput && /^src\/(scientific|geo)\/readers\//u.test(input))
    throw new Error(`PDF citations include the unrelated reader ${input}`)
}

const hdrResult = await build({
  bundle: true,
  format: 'esm',
  logLevel: 'silent',
  metafile: true,
  platform: 'browser',
  stdin: {
    contents: `export * from './src/hdr/index.ts'`,
    loader: 'ts',
    resolveDir: process.cwd(),
  },
  write: false,
})
for (const [input, metadata] of Object.entries(hdrResult.metafile.inputs)) {
  for (const imported of metadata.imports) {
    if (imported.path.startsWith('node:')) {
      throw new Error(`Browser HDR input ${input} contains Node built-in ${imported.path}`)
    }
  }
}

const applicationPlatformResult = await build({
  bundle: true,
  format: 'esm',
  logLevel: 'silent',
  metafile: true,
  platform: 'browser',
  stdin: {
    contents: `
      export * from './src/scientific/astronomy/index.ts'
      export * from './src/scientific/writers/asdf.ts'
      export * from './src/scientific/writers/xisf.ts'
      export * from './src/scientific/writers/fits.ts'
      export * from './src/scientific/ome-zarr/index.ts'
      export * from './src/scientific/index.ts'
      export * from './src/scientific/readers/all.ts'
      export * from './src/geo/index.ts'
      export * from './src/geo/readers/all.ts'
      export * from './src/geo/readers/geozarr/index.ts'
      export * from './src/geo/readers/netcdf.ts'
      export * from './src/operations/index.ts'
      export * from './src/analysis/index.ts'
      export * as inspector from './src/inspect/index.ts'
      export * as blocks from './src/blocks/index.ts'
      export * as convert from './src/convert/index.ts'
      export * as tools from './src/tools.ts'
      export * from './src/analysis/measurements/index.ts'
      export * from './src/analysis/registered/index.ts'
      export * from './src/analysis/project-entry.ts'
      export * from './src/analysis/results.ts'
      export * from './src/analysis/roi-entry.ts'
      export * from './src/analysis/runtime.ts'
      export * from './src/extensions/index.ts'
      export * from './src/evidence.ts'
      export * as writers from './src/writers/index.ts'
      export * as entries from './src/writers/entries.ts'
    `,
    loader: 'ts',
    resolveDir: process.cwd(),
  },
  write: false,
})

const geoShowcaseResult = await build({
  absWorkingDir: process.cwd(),
  alias: geoShowcaseSourceAliases,
  bundle: true,
  entryPoints: ['docs-astro/src/scripts/geo-showcase-worker.ts'],
  format: 'esm',
  logLevel: 'silent',
  metafile: true,
  platform: 'browser',
  write: false,
})
assertGeoShowcaseSourceInputs(Object.keys(geoShowcaseResult.metafile.inputs))

const webCodecResult = await build({
  bundle: true,
  format: 'esm',
  logLevel: 'silent',
  metafile: true,
  platform: 'browser',
  stdin: {
    contents: `
      import { createImageLibrary } from './src/browser.ts'
      import { allWebCodecs } from './src/codec-entries/web.ts'
      export const webImages = createImageLibrary(allWebCodecs)
    `,
    loader: 'ts',
    resolveDir: process.cwd(),
  },
  write: false,
})
for (const [input, metadata] of Object.entries(webCodecResult.metafile.inputs)) {
  for (const imported of metadata.imports) {
    if (imported.path.startsWith('node:')) {
      throw new Error(`Browser web-codec input ${input} contains Node built-in ${imported.path}`)
    }
  }
}
for (const [input, metadata] of Object.entries(applicationPlatformResult.metafile.inputs)) {
  for (const imported of metadata.imports) {
    if (imported.path.startsWith('node:')) {
      throw new Error(
        `Browser application-platform input ${input} contains Node built-in ${imported.path}`,
      )
    }
  }
}

const acceleratorResult = await build({
  bundle: true,
  format: 'esm',
  logLevel: 'silent',
  metafile: true,
  platform: 'browser',
  stdin: {
    contents: `
      export * from './src/accelerator-entries/wasm-jpeg-browser.ts'
      export * from './src/accelerator-entries/wasm-png-browser.ts'
      export * from './src/accelerator-entries/wasm-webp-browser.ts'
      export * from './src/accelerator-entries/wasm-avif-browser.ts'
    `,
    loader: 'ts',
    resolveDir: process.cwd(),
  },
  write: false,
})
for (const [input, metadata] of Object.entries(acceleratorResult.metafile.inputs)) {
  for (const imported of metadata.imports) {
    if (imported.path.startsWith('node:')) {
      throw new Error(`Browser accelerator input ${input} contains Node built-in ${imported.path}`)
    }
  }
}

console.log(
  `Browser bundle OK (${output.length.toLocaleString()} bytes, 10 default codecs; scientific reader, optional JPEG/PNG/WebP/AVIF WASM, and experimental HEIF/HEIC entries remain explicit)`,
)

// Inspect every input, including dynamic imports that would ship as separate chunks.
for (const platform of ['browser', 'node'] as const) {
  const { metafile } = await build({
    entryPoints: [
      'src/browser.ts',
      'src/blocks/index.ts',
      'src/tools.ts',
      'src/readers/pdf.ts',
      ...(platform === 'node' ? ['src/index.ts', 'src/blocks/node.ts'] : []),
    ],
    platform,
    bundle: true,
    format: 'esm',
    splitting: true,
    outdir: 'dist',
    write: false,
    metafile: true,
  })
  for (const path of Object.keys(metafile.inputs))
    if (/^src\/(?:pdf-pages|changes|cite|collect)\//u.test(path))
      throw new Error(`${platform} library imports a separate part: ${path}`)
}
