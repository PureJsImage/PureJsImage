import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { realpath, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { createServer } from 'vite'
import packageJson from '../package.json' with { type: 'json' }
import published from '../tests/fixtures/package-exports-0.28.json' with { type: 'json' }
import { assertPortableInputs } from './check-packed-browser.ts'
import { type PackageExports, resolveExport } from './package-exports.ts'

const exports: PackageExports = packageJson.exports
const specifiers = [
  ...Object.keys(published),
  './cite',
  './cite/pdf',
  './collect',
  './convert',
  './changes',
  './pdf-pages',
].map((path) => `purejsimage${path.slice(1)}`)
const privatePaths = [
  ...Object.keys(exports).filter((path) => exports[path] === null && !path.includes('*')),
  './image-core',
  './geo/readers/geozarr/cloud-grids',
].map((path) => `purejsimage${path.slice(1)}`)

const compiler = resolve(import.meta.dirname, '../node_modules/typescript/bin/tsc')

type Found = ReadonlyMap<string, string | undefined>

/** Compare what one tool resolved with the rules in package.json. Private paths must fail. */
function compare(tool: string, found: Found, conditions: readonly string[]) {
  for (const specifier of [...specifiers, ...privatePaths]) {
    const target = resolveExport(exports, specifier.replace('purejsimage', '.'), conditions)
    const expected = conditions.includes('types') ? target?.replace(/\.js$/u, '.d.ts') : target
    assert.equal(found.get(specifier), expected?.slice(2), `${tool} resolved ${specifier}`)
  }
  console.log(
    `${tool}: ${specifiers.length} published paths match and ${privatePaths.length} private paths fail`,
  )
}

/** Resolve every published path from the installed tarball in the tools people use. */
export async function checkPackageExports(consumerDirectory: string) {
  const directory = await realpath(consumerDirectory)
  const root = join(directory, 'node_modules/purejsimage')
  const inside = (path: string) => relative(root, path).replaceAll('\\', '/')

  await writeFile(
    join(directory, 'resolve-paths.mjs'),
    `const found = ${JSON.stringify([...specifiers, ...privatePaths])}.map((path) => {
      try { return [path, import.meta.resolve(path)] } catch { return [path, null] }
    })
    console.log(JSON.stringify(found))`,
  )
  const node = spawnSync(process.execPath, ['resolve-paths.mjs'], {
    cwd: directory,
    encoding: 'utf8',
  })
  assert.equal(node.status, 0, node.stderr)
  const resolved: unknown = JSON.parse(node.stdout)
  assert(Array.isArray(resolved))
  const byNode = new Map<string, string | undefined>()
  for (const [path, url] of resolved) {
    const file = url === null ? undefined : fileURLToPath(url)
    byNode.set(path, file && existsSync(file) ? inside(file) : undefined)
  }
  compare('Node.js', byNode, ['node', 'import'])

  for (const [platform, ...extra] of [
    ['browser'],
    ['neutral'],
    ['node'],
    ['node', 'browser'],
  ] as const) {
    const options = { platform, ...(extra.length && { conditions: extra }) }
    const found = new Map<string, string | undefined>()
    const result = await build({
      absWorkingDir: directory,
      stdin: {
        resolveDir: directory,
        contents: specifiers.map((path) => `import ${JSON.stringify(path)}`).join('\n'),
      },
      bundle: true,
      format: 'esm',
      ...options,
      metafile: true,
      write: false,
      logLevel: 'silent',
      // This run only asks where each path leads.
      external: ['node:*'],
    })
    const imports = result.metafile.inputs['<stdin>']?.imports ?? []
    assert.equal(imports.length, specifiers.length)
    for (const { original, path } of imports)
      if (original) found.set(original, inside(join(directory, path)))
    for (const path of privatePaths) {
      await assert.rejects(
        build({
          absWorkingDir: directory,
          stdin: { resolveDir: directory, contents: `import ${JSON.stringify(path)}` },
          bundle: true,
          ...options,
          write: false,
          logLevel: 'silent',
        }),
        /Could not resolve/u,
      )
    }
    const conditions = [platform, ...extra]
    compare(`esbuild for ${conditions.join('+')}`, found, ['import', ...conditions])
  }

  const server = await createServer({
    root: directory,
    configFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    ssr: { noExternal: ['purejsimage'] },
  })
  try {
    for (const name of ['client', 'ssr'] as const) {
      const found = new Map<string, string | undefined>()
      for (const path of [...specifiers, ...privatePaths]) {
        const result = await server.environments[name]?.pluginContainer
          .resolveId(path, join(directory, 'resolve-paths.mjs'))
          .catch(() => undefined)
        const file = result?.id.split('?')[0]
        found.set(path, file && existsSync(file) ? inside(file) : undefined)
      }
      compare(
        `Vite for ${name === 'client' ? 'browsers' : 'servers'}`,
        found,
        name === 'client' ? ['import', 'browser'] : ['import', 'node'],
      )
    }
  } finally {
    await server.close()
  }

  await writeFile(
    join(directory, 'resolve-paths.ts'),
    [...specifiers, ...privatePaths].map((path) => `import type {} from '${path}'`).join('\n'),
  )
  for (const [module, moduleResolution, conditions] of [
    ['NodeNext', 'NodeNext', ['types', 'import', 'node']],
    ['NodeNext', 'NodeNext', ['types', 'import', 'node', 'browser']],
    ['Node16', 'Node16', ['types', 'import', 'node']],
    ['ESNext', 'Bundler', ['types', 'import', 'browser']],
    ['ESNext', 'Bundler', ['types', 'import']],
  ] as const) {
    const config = `tsconfig.resolve-${moduleResolution}.json`
    await writeFile(
      join(directory, config),
      JSON.stringify({
        compilerOptions: {
          module,
          moduleResolution,
          noEmit: true,
          strict: true,
          types: [],
          customConditions: conditions.filter((name) => name === 'browser'),
          traceResolution: true,
          skipLibCheck: true,
        },
        files: ['resolve-paths.ts'],
      }),
    )
    const run = spawnSync(process.execPath, [compiler, '-p', config], {
      cwd: directory,
      encoding: 'utf8',
      maxBuffer: 2 ** 28,
    })
    const found = new Map<string, string | undefined>()
    for (const match of run.stdout.matchAll(
      /Module name '(purejsimage[^']*)' was successfully resolved to '([^']+)'/gu,
    )) {
      if (match[1] && match[2]) found.set(match[1], inside(match[2]))
    }
    compare(`TypeScript ${moduleResolution}`, found, conditions)
  }
}

/** `purejsimage/inspect` and `purejsimage/blocks` open a path in Node.js and stay portable elsewhere. */
export async function checkOneImport(consumerDirectory: string, imagePath: string) {
  const directory = await realpath(consumerDirectory)
  // Count files in fresh processes, before the first call can load a codec or a reader.
  for (const entry of [
    'purejsimage',
    'purejsimage/blocks',
    'purejsimage/inspect',
    'purejsimage/convert',
  ]) {
    const run = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { registerHooks } from 'node:module'
      let files = 0
      registerHooks({ load(url, context, next) {
        if (url.startsWith('file:')) files++
        return next(url, context)
      } })
      await import(process.argv[1])
      console.log(files)
    `,
        entry,
      ],
      { cwd: directory, encoding: 'utf8' },
    )
    assert.equal(run.status, 0, run.stderr)
    const count = Number(run.stdout)
    assert(count > 0 && count <= 40, `${entry} loaded ${count} files`)
  }
  const source = `import { openImage } from 'purejsimage/blocks'
import { inspect } from 'purejsimage/inspect'

export const facts = async (input: string | File) => {
  const { reader } = await inspect(input)
  const { width } = await (await openImage(input)).region({ x: 0, y: 0, width: 2, height: 2 }).pixels()
  return { reader: reader?.id, width }
}
`
  await writeFile(join(directory, 'one-import.ts'), source)
  for (const moduleResolution of ['NodeNext', 'Bundler']) {
    const config = `tsconfig.one-import-${moduleResolution}.json`
    await writeFile(
      join(directory, config),
      JSON.stringify({
        compilerOptions: {
          module: moduleResolution === 'Bundler' ? 'ESNext' : moduleResolution,
          moduleResolution,
          target: 'ES2024',
          lib: ['ES2024', 'DOM', 'DOM.Iterable'],
          noEmit: true,
          strict: true,
          types: [],
        },
        files: ['one-import.ts'],
      }),
    )
    const run = spawnSync(process.execPath, [compiler, '-p', config], {
      cwd: directory,
      encoding: 'utf8',
    })
    assert.equal(run.status, 0, run.stdout)
  }
  const options = {
    absWorkingDir: directory,
    bundle: true,
    format: 'esm',
    logLevel: 'silent',
    metafile: true,
    tsconfigRaw: {},
  } as const
  const browser = await build({
    ...options,
    entryPoints: ['one-import.ts'],
    platform: 'browser',
    write: false,
  })
  assertPortableInputs(browser.metafile)
  await build({
    ...options,
    stdin: {
      contents: `import { facts } from './one-import.ts'
        console.log(JSON.stringify(await facts(process.argv[2])))`,
      loader: 'ts',
      resolveDir: directory,
    },
    outfile: join(directory, 'one-import-bundle.mjs'),
    platform: 'node',
  })
  await writeFile(
    join(directory, 'one-import-run.mjs'),
    `import { openImage } from 'purejsimage/blocks'
import { inspect } from 'purejsimage/inspect'
const { reader } = await inspect(process.argv[2])
const { width } = await (await openImage(process.argv[2])).region({ x: 0, y: 0, width: 2, height: 2 }).pixels()
console.log(JSON.stringify({ reader: reader?.id, width }))`,
  )
  for (const args of [
    ['one-import-run.mjs'],
    ['--conditions=browser', 'one-import-run.mjs'],
    ['one-import-bundle.mjs'],
  ]) {
    const run = spawnSync(process.execPath, [...args, imagePath], {
      cwd: directory,
      encoding: 'utf8',
    })
    assert.equal(run.status, 0, run.stderr)
    const facts: unknown = JSON.parse(run.stdout)
    assert.deepEqual(facts, { reader: 'purejsimage/png', width: 2 })
  }
  console.log('One import path opens a file in Node.js and bundles for browsers')
}

interface Resolver {
  resolve(
    context: object,
    from: string,
    request: string,
    state: object,
    callback: (error: Error | null, file?: string | false) => void,
  ): void
}
type Webpack = (options: object) => {
  readonly resolverFactory: { get(type: string, options: object): Resolver }
}
const isWebpack = (value: unknown): value is Webpack => typeof value === 'function'

/** The same comparison in webpack, which only the integration packages install. */
export async function checkWebpackExports(consumerDirectory: string) {
  const directory = await realpath(consumerDirectory)
  const root = join(directory, 'node_modules/purejsimage')
  const webpack: unknown = createRequire(import.meta.url)('webpack')
  assert(isWebpack(webpack))
  for (const [target, conditions] of [
    ['web', ['browser']],
    ['node', ['node']],
    ['electron-renderer', ['node', 'browser']],
  ] as const) {
    const resolver = webpack({
      context: directory,
      mode: 'production',
      target,
      entry: './none.mjs',
    }).resolverFactory.get('normal', { dependencyType: 'esm' })
    const found = new Map<string, string | undefined>()
    for (const path of [...specifiers, ...privatePaths]) {
      const file = await new Promise<string | undefined>((done) => {
        resolver.resolve({}, directory, path, {}, (_error, found) => done(found || undefined))
      })
      found.set(path, file && relative(root, file).replaceAll('\\', '/'))
    }
    compare(`webpack for ${target}`, found, ['import', 'module', ...conditions])
  }
}
