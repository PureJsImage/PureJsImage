// The test server gets this build() instead of Astro's while CI records the browser tests.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { type AstroInlineConfig, build as astro, type IntegrationResolvedRoute } from 'astro'
import { address, closure, local, need, needs } from './ci-bundles.ts'
import { site } from './ci-playwright.ts'

// Astro runs `page.astro?astro&type=script`. Keep virtual modules, because they connect pages.
const clean = (id: string) => {
  const path = id.split('?')[0] ?? ''
  return path.startsWith('/') ? local(path) : `site:${path}`
}

// Vite expands folder searches before the plugin sees them. A few modules also read files by name.
function readsOf(file: string) {
  if (!/^(?:docs-astro|scripts)\//u.test(file) || !existsSync(file)) return []
  const code = readFileSync(file, 'utf8')
  const searches = [...code.matchAll(/import\.meta\.glob(?:<[^(]*>)?\(\s*'([^']+)'/gu)]
  const names = code.includes("'node:fs'") ? [...code.matchAll(/'([\w./-]+\/[\w./-]+)'/gu)] : []
  return [
    ...searches.map(([, search = '']) => `glob:${join(dirname(file), search)}`),
    ...names.flatMap(([, name = '']) => {
      const found = statSync(name, { throwIfNoEntry: false })
      return found ? [found.isDirectory() ? `${name}/` : name] : []
    }),
  ]
}

export async function build(config: AstroInlineConfig) {
  let routes: readonly IntegrationResolvedRoute[] = []
  const plugin = {
    name: 'ci-reads',
    generateBundle(
      this: { getModuleIds(): Iterable<string>; getModuleInfo(id: string): Module | null },
      _: unknown,
      bundle: Record<string, Chunk>,
    ) {
      for (const [name, chunk] of Object.entries(bundle)) {
        const files = chunk.moduleIds
          ? chunk.moduleIds.map(clean)
          : (chunk.originalFileNames ?? []).map((file) =>
              local(file.split('?')[0] ?? '', 'docs-astro'),
            )
        // Vite bundles a worker first, and then lists its files again without their modules.
        if (chunk.moduleIds || files.length) need(`file:${name}`, files)
        for (const css of chunk.viteMetadata?.importedCss ?? []) need(`file:${css}`, files)
        // Astro moves short scripts into the page. They belong to their component.
        if (chunk.facadeModuleId?.includes('type=script'))
          need(`page:${clean(chunk.facadeModuleId)}`, files)
      }
      for (const id of this.getModuleIds()) {
        const info = this.getModuleInfo(id)
        // A page loads its other scripts by address, and shows an example without running it.
        if (!info || /type=script|[?&](?:raw|url)\b/u.test(id)) continue
        const imports = [...info.importedIds, ...info.dynamicallyImportedIds]
        need(`page:${clean(id)}`, [
          clean(id),
          ...readsOf(clean(id)),
          ...imports.map((file) =>
            /[?&](?:raw|url)\b/u.test(file) ? clean(file) : `page:${clean(file)}`,
          ),
        ])
      }
    },
  }
  site.building = true
  await astro({
    ...config,
    vite: { plugins: [plugin], worker: { plugins: () => [plugin] } },
    integrations: [
      {
        name: 'ci-reads',
        hooks: {
          'astro:routes:resolved': (result) => {
            routes = result.routes
          },
        },
      },
    ],
  })
  site.building = false
  const out = String(config.outDir)
  for (const entry of readdirSync(out, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = relative(out, join(entry.parentPath, entry.name))
    const source = `docs-astro/public/${file}`
    let sources: string[] | undefined
    if (existsSync(source)) sources = [source]
    else if (needs.has(`file:${file}`)) sources = closure(`file:${file}`)
    else if (!file.startsWith('_astro/')) {
      const path = `/${file.replace(/(^|\/)index\.html$/u, '$1').replace(/\.html$/u, '')}`
      const route = routes.find(({ patternRegex: r }) => r.test(path) || r.test(`${path}/`))
      if (route) sources = closure(`page:${local(route.entrypoint, 'docs-astro')}`)
    }
    if (!sources) {
      console.warn(`Cannot find the sources of ${file}`)
      sources = ['docs-astro/', 'src/']
    }
    need(address(local(join(out, file))), [
      ...sources,
      'docs-astro/astro.config.ts',
      'docs-astro/tsconfig.json',
    ])
  }
}
interface Module {
  importedIds: readonly string[]
  dynamicallyImportedIds: readonly string[]
}
interface Chunk {
  moduleIds?: string[]
  originalFileNames?: string[]
  facadeModuleId?: string | null
  viteMetadata?: { importedCss: Set<string> }
}
