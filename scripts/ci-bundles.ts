// Find the sources in a bundle. Tests that import esbuild get this build() while CI records them.
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, extname, relative, resolve } from 'node:path'
import type { BuildOptions, Loader, Plugin } from 'esbuild'

const esbuild: typeof import('esbuild') = createRequire(import.meta.url)('esbuild')
export const local = (file: string, from = '.') => relative(process.cwd(), resolve(from, file))
/** Every source of every bundle that this process built. */
export const inputs = new Set<string>()

// What a file always needs in a browser. Names such as `request:/demo/` only connect files.
export const needs = new Map<string, Set<string>>()
export function need(name: string, files: Iterable<string>) {
  const list = needs.get(name) ?? new Set()
  for (const file of files) list.add(file)
  needs.set(name, list)
}
export function closure(name: string) {
  const seen = new Set([name])
  for (const file of seen) for (const next of needs.get(file) ?? []) seen.add(next)
  return [...seen].filter((file) => !/^(?:file|page|part|request|script|server|site):/u.test(file))
}
/** The entry points of the bundles that this process built. */
export const entries = new Set<string>()

// One bundle can hold every reader, because it includes all dynamic imports. The browser runs
// few of them. Each one writes its name to the console when it runs.
export const mark = '[runs] '
const script = /\.[cm]?[jt]sx?$/u
const marks = (lazy: ReadonlySet<string>): Plugin => ({
  name: 'marks',
  setup({ onLoad }) {
    // esbuild compiles this filter with Go, which rejects the u flag.
    onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async ({ path }) => {
      const file = local(path)
      if (!lazy.has(file)) return
      const type = extname(path).replace(/^\.[cm]?/u, '')
      const loader: Loader = type === 'ts' || type === 'tsx' || type === 'jsx' ? type : 'js'
      const code = `console.debug(${JSON.stringify(mark + file)});`
      return { contents: code + (await readFile(path, 'utf8')), loader }
    })
  },
})

export async function build(options: BuildOptions) {
  const { PJI_BROWSER: browser, PJI_SERVER: server } = process.env
  const from = options.absWorkingDir
  // The server and some specs check the size of a bundle, so keep the plain files. A split bundle
  // needs no marks, because the browser asks for each part.
  const plain = !browser || Boolean(server) || options.splitting === true
  const write = plain && (options.write ?? true)
  const result = await esbuild.build<BuildOptions & { metafile: true }>({
    ...options,
    metafile: true,
    write,
  })
  const { metafile } = result
  for (const file of Object.keys(metafile.inputs)) inputs.add(local(file, from))
  if (!options.metafile) Reflect.deleteProperty(result, 'metafile')
  if (!browser) return result
  const lazy = new Set<string>()
  for (const [file, { imports }] of Object.entries(metafile.inputs)) {
    for (const { path, kind, external } of imports) {
      if (external) continue
      if (kind === 'dynamic-import' && script.test(path)) lazy.add(local(path, from))
      else need(local(file, from), [local(path, from)])
    }
  }
  for (const [file, { entryPoint, inputs }] of Object.entries(metafile.outputs)) {
    const sources = (entryPoint ? [entryPoint] : Object.keys(inputs)).map((f) => local(f, from))
    need(address(local(file, from)), sources)
    if (options.splitting) need(`part:${basename(file)}`, sources)
    else for (const source of sources) entries.add(source)
  }
  if (options.splitting) return result
  const plugins = [...(options.plugins ?? []), marks(lazy)]
  if (!server) return esbuild.build({ ...options, plugins })
  const { outputFiles } = await esbuild.build({ ...options, plugins, write: false })
  for (const { path, contents } of outputFiles) marked.set(path, contents)
  return result
}
/** The server sends these in place of the plain files. */
export const marked = new Map<string, Uint8Array>()
/** The address of a file that the test server built. */
export const address = (file: string) =>
  `request:${file.replace(/^benchmark\/\.tmp\/browser-(?:tests|photos)/u, '')}`
