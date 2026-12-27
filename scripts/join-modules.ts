import { globSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { build } from 'esbuild'

// Node opens each file on the way to the first call. Join files it always needs together.
// The other entry points can still import the same bindings at their old paths. Leave the
// declarations from tsc alone and build the maps from the original TypeScript.
const specifier = (from: string, to: string) => {
  const path = relative(dirname(from), to).split(sep).join('/')
  return path.startsWith('.') ? path : `./${path}`
}

async function joinModules(main: string, parts: string[]) {
  const file = `dist/${main}.js`
  const { metafile } = await build({
    entryPoints: globSync(parts.map((part) => `dist/${part}.js`)).sort(),
    format: 'esm',
    outdir: 'dist',
    metafile: true,
    write: false,
  })
  const sources = new Set([resolve(`src/${main}.ts`)])
  const lines = [`export * from './src/${main}.ts'`]
  const forwards = new Map<string, string>()
  for (const { entryPoint, exports } of Object.values(metafile.outputs)) {
    if (!entryPoint || !exports.length) throw new Error(`Missing exports in ${entryPoint}`)
    const source = entryPoint.replace(/^dist\//u, 'src/').replace(/\.js$/u, '.ts')
    sources.add(resolve(source))
    // Each block has a different export named text.
    const prefix = `m${sources.size}_`
    const names = exports.map((name) => `${name} as ${prefix}${name}`)
    const original = exports.map((name) => `${prefix}${name} as ${name}`)
    lines.push(`export { ${names.join(', ')} } from './${source}'`)
    forwards.set(
      entryPoint,
      `export { ${original.join(', ')} } from '${specifier(entryPoint, file)}'\n`,
    )
  }
  await build({
    stdin: { contents: lines.join('\n'), resolveDir: process.cwd() },
    outfile: file,
    bundle: true,
    format: 'esm',
    target: 'esnext',
    sourcemap: 'linked',
    plugins: [
      {
        name: 'keep-other-files',
        setup({ onResolve }) {
          onResolve({ filter: /^\./ }, ({ path, resolveDir, kind }) => {
            const source = resolve(resolveDir, path)
            if (kind !== 'dynamic-import' && sources.has(source)) return
            const target = resolve('dist', relative('src', source).replace(/\.ts$/u, '.js'))
            return { path: specifier(file, target), external: true }
          })
        },
      },
    ],
  })
  for (const [path, contents] of forwards) await writeFile(path, contents)
  await checkOrder(file)
}

/** A file outside that needs a joined one would run first, and find its values undefined. */
async function checkOrder(file: string) {
  const { metafile } = await build({
    entryPoints: [file],
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'node',
    outdir: 'unused',
    metafile: true,
    write: false,
  })
  const needed = (from: string) =>
    (metafile.inputs[from]?.imports ?? []).flatMap(({ kind, path, external }) =>
      kind === 'import-statement' && !external ? [path] : [],
    )
  const outside = new Set(needed(file))
  for (const from of outside)
    for (const path of needed(from)) {
      if (path === file) throw new Error(`${from} needs a part of ${file}. Join it too.`)
      outside.add(path)
    }
}

// Keep the host import in open-node and open-browser. Putting it here makes Vite emit
// hundreds of extra chunks for apps that only use createImageLibrary.
await joinModules('blocks/entry', [
  'blocks/chain',
  'blocks/*/block',
  'blocks/block',
  'blocks/catalog',
  'blocks/check',
  'blocks/choice',
  'blocks/definitions',
  'blocks/describe',
  'blocks/names',
  'blocks/nested',
  'blocks/other',
  'blocks/outputs',
  'blocks/results/look-options',
  'blocks/results/model-options',
])
await joinModules('image-core', ['raw-input'])
await joinModules('image', ['node-image'])
await joinModules('inspect/inspect', ['inspect/error'])
