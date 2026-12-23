// Preload before the test server or a test imports esbuild. Keep build options and plugins intact.
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BuildOptions, Metafile } from 'esbuild'

const require = createRequire(import.meta.url)
const esbuild: typeof import('esbuild') = require('esbuild')
export const inputs = new Set<string>()
function collect(meta: Metafile, options: BuildOptions) {
  const local = (file: string) =>
    relative(process.cwd(), resolve(options.absWorkingDir ?? '.', file))
  for (const file of Object.keys(meta.inputs)) inputs.add(local(file))
  if (!process.env.PJI_SERVER) return
  for (const [file, output] of Object.entries(meta.outputs)) {
    const path = local(file)
    if (!path.startsWith('benchmark/.tmp/browser-')) continue
    const name = resolve(process.env.PJI_SERVER, path)
    mkdirSync(dirname(name), { recursive: true })
    const files = Object.keys(output.inputs).map(local)
    if (files.some((file) => file.startsWith('dist/'))) files.push('src/')
    writeFileSync(`${name}.json`, JSON.stringify(files))
  }
}

export async function build(options: BuildOptions) {
  const result = await esbuild.build({ ...options, metafile: true })
  collect(result.metafile, options)
  if (!options.metafile) Reflect.deleteProperty(result, 'metafile')
  return result
}

// Playwright loads the server, the specs and their helpers as Node modules.
if (process.env.PJI_BROWSER)
  registerHooks({
    resolve(id, context, next) {
      if (id === '@playwright/test' && context.parentURL?.endsWith('.pw.ts'))
        return { url: new URL('./ci-browser.ts', import.meta.url).href, shortCircuit: true }
      if (
        id === 'esbuild' &&
        context.parentURL &&
        !context.parentURL.includes('/node_modules/') &&
        context.parentURL !== import.meta.url
      )
        return { url: import.meta.url, shortCircuit: true }
      const result = next(id, context)
      if (result.url.startsWith('file:')) {
        const path = relative(process.cwd(), fileURLToPath(result.url))
        if (!path.startsWith('..') && !path.includes('node_modules/') && !path.endsWith('.pw.ts'))
          inputs.add(path)
        if (path.startsWith('dist/')) inputs.add('src/')
      }
      return result
    },
  })
