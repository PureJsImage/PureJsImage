import child from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import threads from 'node:worker_threads'

const exists = fs.existsSync
const readFile = fs.readFileSync
const write = fs.writeFileSync
const append = fs.appendFileSync
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

function pathOf(value: unknown) {
  if (value instanceof URL) return fileURLToPath(value)
  if (typeof value === 'string') return value.startsWith('file:') ? fileURLToPath(value) : value
  if (value instanceof Uint8Array) return Buffer.from(value).toString()
  throw new Error('Unknown path')
}

// Each fork owns its file. A pending record survives a killed worker or a failed preload.
export function startRecording(
  test: string,
  directory: string,
  root = process.cwd(),
  id: string = randomUUID(),
  nested = false,
) {
  const reads = new Set<string>([test])
  // Workers are often terminated after the last message, before the exit hook.
  const streaming = !threads.isMainThread
  const journal = join(directory, `${id}.log`)
  const add = (path: string) => {
    if (reads.has(path)) return
    if (streaming) append(journal, `${JSON.stringify(path)}\n`)
    reads.add(path)
  }
  const dir = resolve(directory)
  fs.mkdirSync(dir, { recursive: true })
  const fallback = () => add('src/')
  function read(value: unknown, folder = false) {
    try {
      const path = relative(root, resolve(pathOf(value)))
      if (path === '..' || path.startsWith('../')) return
      // tsc mirrors src in dist. The few entries joined by the build have source maps.
      if (path.startsWith('dist/') && !reads.has(path)) {
        const source = path.replace(/^dist\//u, 'src/').replace(/\.js$/u, '.ts')
        if (!exists(resolve(root, source)) || folder) fallback()
        else {
          add(source)
          add('scripts/join-modules.ts')
          const map = resolve(root, `${path}.map`)
          if (exists(map)) {
            const data: unknown = JSON.parse(readFile(map, 'utf8'))
            if (object(data) && Array.isArray(data.sources)) {
              for (const file of data.sources) {
                if (typeof file === 'string') add(relative(root, resolve(dirname(map), file)))
                else fallback()
              }
            } else fallback()
          }
        }
      }
      add(folder ? `${path}/` : path)
    } catch {
      fallback()
    }
  }
  registerHooks({
    resolve(specifier, context, next) {
      try {
        const result = next(specifier, context)
        if (result.url.startsWith('file:')) read(result.url)
        return result
      } catch (error) {
        if (specifier.startsWith('.') && context.parentURL?.startsWith('file:'))
          read(new URL(specifier, context.parentURL))
        else if (/^[a-z@]/iu.test(specifier)) read(resolve(root, 'node_modules', specifier), true)
        else fallback()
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
        if (typeof pattern !== 'string') fallback()
        else add(`glob:${relative(root, resolve(cwd, pattern))}`)
      }
    } else
      read(
        args[0],
        /^(readdir|opendir|cp)/u.test(name) || (object(args[1]) && args[1].recursive === true),
      )
  }
  function intercept(target: object, name: string, before: (args: unknown[]) => void) {
    const original: unknown = Reflect.get(target, name)
    if (typeof original !== 'function') return
    function capture(fn: unknown) {
      if (typeof fn !== 'function') throw new Error('Invalid function')
      return function (this: unknown, ...args: unknown[]) {
        try {
          before(args)
        } catch {
          fallback()
        }
        return Reflect.apply(fn, this, args)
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
    if (object(opts.env) && opts.env.PJI_CHILD) {
      fallback()
      return opts
    }
    const token = randomUUID()
    write(join(dir, `${token}.json`), JSON.stringify({ test, reads: ['src/'], ms: 0 }))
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
      if (
        name !== 'fork' &&
        (basename(file) !== 'node' || (name.startsWith('exec') && !name.startsWith('execFile')))
      ) {
        fallback()
        return
      }
      if (
        Array.isArray(args[1]) &&
        args[1].some(
          (arg: unknown) => arg === '--permission' || arg === '--experimental-permission',
        )
      ) {
        // A restricted child cannot load the recorder. Preserve its permissions.
        fallback()
        return
      }
      const index = Array.isArray(args[1]) ? 2 : 1
      if (typeof args[index] === 'function') args.splice(index, 0, {})
      args[index] = childOptions(args[index], false)
    })
  }
  threads.Worker = new Proxy(threads.Worker, {
    construct(target, args: unknown[], newTarget) {
      if (!object(args[1]) || !args[1].eval) read(args[0])
      if (object(args[1]) && args[1].env === threads.SHARE_ENV) fallback()
      else args[1] = childOptions(args[1], true)
      return Reflect.construct(target, args, newTarget)
    },
  })
  syncBuiltinESMExports()
  const save = (ms: number) =>
    write(join(dir, `${id}.json`), JSON.stringify({ test, reads: [...reads], ms }))
  if (streaming) save(0)
  else if (!nested) {
    // Vitest can skip the entire file without running afterAll.
    write(join(dir, `${id}.json`), JSON.stringify({ test, reads: [test, 'src/'], ms: 1 }))
  }
  return { read, reads, save, fallback, usedEsbuild: () => service }
}

if (process.env.PJI_CHILD) {
  const values: unknown = JSON.parse(process.env.PJI_CHILD)
  delete process.env.PJI_CHILD
  if (
    Array.isArray(values) &&
    values.length === 4 &&
    values[0] &&
    values[1] &&
    values[2] &&
    values[3] &&
    values.every((v: unknown) => typeof v === 'string')
  ) {
    const trace = startRecording(values[0], values[1], values[2], values[3], true)
    process.on('exit', () => trace.save(0))
  }
}
