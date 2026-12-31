import child from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import threads from 'node:worker_threads'

// Keep the originals, because the recorder replaces them below.
const { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } = fs
const { realpathSync, statSync } = fs
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

function pathOf(value: unknown) {
  if (value instanceof URL) return fileURLToPath(value)
  if (typeof value === 'string') return value.startsWith('file:') ? fileURLToPath(value) : value
  if (value instanceof Uint8Array) return Buffer.from(value).toString()
  throw new Error('Unknown path')
}

// Tests give these programs the files to look at. Any other program may read the whole checkout.
// Playwright starts ldconfig when WebKit runs for the first time on a machine.
const viewers = /^(?:magick|python3|uv|chrome|firefox|pw_run\.sh|ldconfig|pdftoppm|tesseract)$/u

// Each process owns two files. The log keeps every read, even when the process is killed.
export function startRecording(
  test: string,
  directory: string,
  root = process.cwd(),
  id: string = randomUUID(),
  nested = false,
) {
  const reads = new Set<string>([test])
  const dir = resolve(directory)
  const journal = join(dir, `${id}.log`)
  fs.mkdirSync(dir, { recursive: true })
  const save = (ms: number) =>
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ test, reads: [test], ms }))
  function add(path: string) {
    // The lock file stands for installed packages.
    if (reads.has(path) || path.startsWith('node_modules/')) return
    appendFileSync(journal, `${JSON.stringify(path)}\n`)
    reads.add(path)
  }
  const inside = (path: string) => path !== '..' && !path.startsWith('../')
  // Use this when the reads are unknown. Then every change runs the check.
  const everything = () => add('/')

  // tsc mirrors src in dist. The few entries joined by the build have source maps.
  function built(path: string, folder: boolean) {
    const source = path.replace(/^dist\//u, 'src/').replace(/\.js$/u, '.ts')
    if (folder) return add('src/')
    add(source)
    // Playwright looks for a tsconfig.json beside each module. Nothing builds one.
    if (!existsSync(resolve(root, path))) return
    if (!existsSync(resolve(root, source))) return add('src/')
    add('scripts/join-modules.ts')
    const map = resolve(root, `${path}.map`)
    if (!existsSync(map)) return
    const data: unknown = JSON.parse(readFileSync(map, 'utf8'))
    if (!object(data) || !Array.isArray(data.sources)) return add('src/')
    for (const file of data.sources) {
      if (typeof file === 'string') add(relative(root, resolve(dirname(map), file)))
      else add('src/')
    }
  }
  function read(value: unknown, folder = false) {
    // The call that opened a descriptor recorded its path. Text in an address has none.
    if (typeof value === 'number' || /^(?:data|blob):/u.test(String(value))) return
    try {
      const file = resolve(pathOf(value))
      let path = relative(root, file)
      if (!inside(path) || reads.has(folder ? `${path}/` : path) || (!path && !folder)) return
      add(folder ? `${path}/` : path)
      if (existsSync(file)) {
        // Git reports the target of a link. CLAUDE.md points to AGENTS.md, for example.
        const target = relative(root, realpathSync(file))
        if (target !== path && inside(target)) add(folder ? `${target}/` : target)
      }
      // The build copies dist, the guides and npm/AGENTS.md here before npm packs them.
      if (path === '.tmp/package') {
        for (const name of existsSync(file) ? readdirSync(file) : [])
          read(join(file, name), !name.includes('.'))
        return
      }
      if (path.startsWith('.tmp/package/')) {
        path = path.slice('.tmp/package/'.length)
        if (path === 'AGENTS.md' || path === 'CLAUDE.md') path = 'npm/AGENTS.md'
        add(folder ? `${path}/` : path)
      }
      if (path === 'dist' || path.startsWith('dist/')) built(path, folder)
    } catch {
      everything()
    }
  }
  registerHooks({
    resolve(specifier, context, next) {
      try {
        const result = next(specifier, context)
        if (result.url.startsWith('file:')) read(result.url)
        return result
      } catch (error) {
        // A package that is missing now can only arrive with a change of the lock file.
        if (/^(?:\.|\/|file:)/u.test(specifier)) {
          if (context.parentURL?.startsWith('file:')) read(new URL(specifier, context.parentURL))
          else everything()
        }
        throw error
      }
    },
    load(url, context, next) {
      if (url.startsWith('file:')) read(url)
      return next(url, context)
    },
  })

  function observe(name: string, args: unknown[]) {
    if (name.startsWith('glob')) {
      const cwd = object(args[1]) && args[1].cwd !== undefined ? pathOf(args[1].cwd) : process.cwd()
      for (const pattern of Array.isArray(args[0]) ? args[0] : [args[0]]) {
        if (typeof pattern !== 'string') everything()
        else add(`glob:${relative(root, resolve(cwd, pattern))}`)
      }
    } else
      read(
        args[0],
        /^(readdir|opendir|cp)/u.test(name) || (object(args[1]) && args[1].recursive === true),
      )
  }
  let searching = false
  function intercept(target: object, name: string, before: (args: unknown[]) => void) {
    const original: unknown = Reflect.get(target, name)
    if (typeof original !== 'function') return
    function capture(fn: unknown) {
      if (typeof fn !== 'function') throw new Error('Invalid function')
      return function (this: unknown, ...args: unknown[]) {
        if (searching) return Reflect.apply(fn, this, args)
        try {
          before(args)
        } catch {
          everything()
        }
        // A search reads folders through these functions. Its pattern already says enough.
        searching = name === 'globSync'
        try {
          return Reflect.apply(fn, this, args)
        } finally {
          searching = false
        }
      }
    }
    const custom: unknown = Reflect.get(original, promisify.custom)
    const proxy = Object.assign(capture(original), original)
    if (typeof custom === 'function') Reflect.set(proxy, promisify.custom, capture(custom))
    Reflect.set(target, name, proxy)
  }
  for (const api of [fs, fs.promises]) {
    for (const name of Object.keys(api)) {
      if (
        /^(readFile|access|open|openAsBlob|createReadStream|stat|statfs|lstat|readlink|exists|realpath|copyFile|cp|opendir|readdir|glob|watch|watchFile)(Sync)?$/u.test(
          name,
        )
      )
        intercept(api, name, (args) => observe(name, args))
    }
  }
  for (const fn of [fs.realpath, fs.realpathSync]) intercept(fn, 'native', (args) => read(args[0]))

  function childOptions(options: unknown, worker: boolean) {
    const opts = object(options) ? options : {}
    // The test of this file records inside a recorded process.
    if (object(opts.env) && opts.env.PJI_CHILD) return opts
    const token = randomUUID()
    // The child replaces this record when it starts.
    writeFileSync(join(dir, `${token}.json`), JSON.stringify({ test, reads: ['src/'], ms: 0 }))
    const env = object(opts.env) ? opts.env : process.env
    const preload = `--import=${import.meta.url}`
    const next = {
      ...opts,
      env: {
        ...env,
        PJI_CHILD: JSON.stringify([test, dir, root, token]),
        NODE_OPTIONS: [env.NODE_OPTIONS, preload].filter(Boolean).join(' '),
      },
    }
    if (!worker) return next
    return {
      ...next,
      execArgv: [...(Array.isArray(opts.execArgv) ? opts.execArgv : process.execArgv), preload],
    }
  }
  // Record the files and folders on a command line. Say whether it can reach other files here.
  function command(file: string, args: unknown, options: unknown) {
    const words = [file, ...(Array.isArray(args) ? args : [])].filter((w) => typeof w === 'string')
    let cwd = resolve(object(options) && options.cwd !== undefined ? pathOf(options.cwd) : '.')
    if (file === 'git' && words[1] === '-C') cwd = resolve(cwd, words[2] ?? '')
    for (const word of words) {
      const path = resolve(cwd, word.slice(word.startsWith('-') ? word.indexOf('=') + 1 : 0))
      if (path !== cwd && inside(relative(root, path)) && existsSync(path))
        read(path, statSync(path).isDirectory())
    }
    return inside(relative(root, cwd)) || words.some((word) => word.includes(root))
  }
  let service = false
  for (const name of [
    'spawn',
    'spawnSync',
    'execFile',
    'execFileSync',
    'fork',
    'exec',
    'execSync',
  ]) {
    intercept(child, name, (args) => {
      const file = pathOf(args[0])
      if (basename(file) === 'esbuild' && process.env.PJI_RECORD && !nested) {
        service = true
        return
      }
      const index = Array.isArray(args[1]) ? 2 : 1
      const shell = name.startsWith('exec') && !name.startsWith('execFile')
      if (shell || (name !== 'fork' && basename(file) !== 'node')) {
        // A Git command in a temporary folder has nothing to do with this checkout.
        if (command(file, args[1], args[index]) && !viewers.test(basename(file))) everything()
        return
      }
      command(file, args[1], args[index])
      // A restricted child cannot load the recorder. It can only read what its options allow.
      const flags = Array.isArray(args[1]) ? args[1].map(String) : []
      if (flags.some((flag) => /^--(?:experimental-)?permission$/u.test(flag))) {
        if (flags.some((flag) => flag.startsWith('--allow-'))) everything()
        return
      }
      if (typeof args[index] === 'function') args.splice(index, 0, {})
      args[index] = childOptions(args[index], false)
    })
  }
  threads.Worker = new Proxy(threads.Worker, {
    construct(target, args: unknown[], newTarget) {
      if (!object(args[1]) || !args[1].eval) read(args[0])
      if (object(args[1]) && args[1].env === threads.SHARE_ENV) everything()
      else args[1] = childOptions(args[1], true)
      return Reflect.construct(target, args, newTarget)
    },
  })
  syncBuiltinESMExports()
  save(0)
  return { read, reads, save, add, everything, usedEsbuild: () => service }
}

if (process.env.PJI_CHILD) {
  const values: unknown = JSON.parse(process.env.PJI_CHILD)
  delete process.env.PJI_CHILD
  if (
    Array.isArray(values) &&
    values.length === 4 &&
    values.every((v: unknown) => typeof v === 'string' && v)
  )
    startRecording(values[0], values[1], values[2], values[3], true)
}
