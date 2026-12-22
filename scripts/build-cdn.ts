import { readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { build } from 'esbuild'

// The module for `<script type="module">`. Photo conversion is bundled. Everything else, such as
// `inspect` or a rare codec, loads the ordinary files of dist when it is first used.
const directory = 'dist/cdn'
const main = `
  export * from './browser.js'
  export { avifCodec } from './codec-entries/avif.js'
  export { gifCodec } from './codec-entries/gif.js'
  export { jpegCodec } from './codec-entries/jpeg.js'
  export { pngCodec } from './codec-entries/png.js'
  export { allWebCodecs } from './codec-entries/web.js'
  export { webpCodec } from './codec-entries/webp.js'
`

// What the short functions and `convert` load on use and what belongs to photo conversion.
const loadsOnUse = /^(?:browser-functions|convert\/.+|inspect\/.+)\.js$/u
const photoParts =
  /^(?:convert\/(?:index|photo)|codec-entries\/(?:avif|gif|jpeg|png|webp)|inspect\/browser-formats|browser-platform|executor|explain|variants)\.js$/u

await rm(directory, { recursive: true, force: true })
const result = await build({
  stdin: { contents: main, resolveDir: 'dist', sourcefile: 'main.js' },
  bundle: true,
  format: 'esm',
  splitting: true,
  minify: true,
  platform: 'browser',
  target: 'es2022',
  outdir: directory,
  entryNames: 'main',
  chunkNames: 'photo-[hash]',
  metafile: true,
  logLevel: 'warning',
  plugins: [
    {
      name: 'use-dist',
      setup({ onLoad, onResolve }) {
        // One error class for the bundle and for the files outside it.
        onResolve({ filter: /\/errors\.js$/ }, () => ({ path: '../errors.js', external: true }))
        onResolve({ filter: /^\./ }, ({ path, importer, kind }) => {
          if (kind !== 'dynamic-import' || !loadsOnUse.test(relative('dist', importer))) return
          const part = relative('dist', resolve(dirname(importer), path))
          return photoParts.test(part) ? undefined : { path: `../${part}`, external: true }
        })
        onLoad({ filter: /\/browser-runtime\.js$/ }, async ({ path }) => {
          const source = await readFile(path, 'utf8')
          const worker = "'./browser-jpegxl-worker.js'"
          if (!source.includes(worker)) throw new Error('browser-runtime.js has a new worker path')
          return { contents: source.replace(worker, "'../browser-jpegxl-worker.js'") }
        })
      },
    },
  ],
})
const names = result.metafile.outputs[`${directory}/main.js`]?.exports
if (!names?.includes('createImageLibrary')) throw new Error('The CDN bundle has no exports')

// jsDelivr serves the default file at the address of the package itself, so a relative import
// would miss this folder. This entry works out where the other files are.
await writeFile(
  `${directory}/index.js`,
  `const here = new URL(import.meta.url)
const folder = here.pathname.endsWith('.js') ? '.' : \`\${here.pathname.replace(/\\/$/, '')}/dist/cdn/\`
export const { ${names.join(', ')} } = await import(new URL('main.js', new URL(folder, here)).href)
`,
)
