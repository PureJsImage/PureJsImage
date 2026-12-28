import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { failure, measure, type Trial } from './result.ts'

const require = createRequire(import.meta.url)

// This function runs in the guest. Thrown Errors lose their custom fields in transit.
async function invoke(run: (input: Uint8Array) => Promise<unknown>, input: Uint8Array) {
  try {
    return await run(input)
  } catch (error) {
    if (!(error instanceof Error)) throw error
    return {
      error: {
        name: error.name,
        message: error.message,
        code: 'code' in error ? error.code : undefined,
        details: 'details' in error ? error.details : undefined,
      },
    }
  }
}

export async function isolated(trial: Trial, memoryLimit: number) {
  const path = process.env.PJI_ISOLATED_VM
  assert(path)
  assert(process.execArgv.includes('--no-node-snapshot'), 'Start Node with --no-node-snapshot')
  const ivm: unknown = require(resolve(path))
  const pkg: unknown = require(resolve(path, 'package.json'))
  assert(pkg && typeof pkg === 'object' && 'version' in pkg && typeof pkg.version === 'string')
  assert(ivm && typeof ivm === 'object' && 'Isolate' in ivm && typeof ivm.Isolate === 'function')
  const start = performance.now()
  const isolate: unknown = Reflect.construct(ivm.Isolate, [{ memoryLimit }])
  assert(
    isolate &&
      typeof isolate === 'object' &&
      'dispose' in isolate &&
      typeof isolate.dispose === 'function',
  )
  try {
    assert('createContext' in isolate && typeof isolate.createContext === 'function')
    assert('compileModule' in isolate && typeof isolate.compileModule === 'function')
    assert(
      'getHeapStatisticsSync' in isolate && typeof isolate.getHeapStatisticsSync === 'function',
    )
    const context: unknown = await isolate.createContext()
    const job: unknown = await isolate.compileModule(trial.code)
    const mod: unknown = await isolate.compileModule(
      `import {run} from "job"; export const call = input => (${invoke})(run, input)`,
    )
    assert(
      mod &&
        typeof mod === 'object' &&
        'instantiate' in mod &&
        typeof mod.instantiate === 'function',
    )
    await mod.instantiate(context, (name: unknown) => {
      if (name === 'job') return job
      throw Error('Unexpected import')
    })
    assert('evaluate' in mod && typeof mod.evaluate === 'function')
    await mod.evaluate({ timeout: 15000, promise: true })
    assert('namespace' in mod && mod.namespace && typeof mod.namespace === 'object')
    assert('get' in mod.namespace && typeof mod.namespace.get === 'function')
    const ref: unknown = await mod.namespace.get('call', { reference: true })
    assert(ref && typeof ref === 'object' && 'apply' in ref && typeof ref.apply === 'function')
    const apply = ref.apply.bind(ref)
    const stats = isolate.getHeapStatisticsSync.bind(isolate)
    const result = await measure(
      trial,
      start,
      async () => {
        const value: unknown = await apply(undefined, [trial.input], {
          timeout: 15000,
          arguments: { copy: true },
          result: { promise: true, copy: true },
        })
        if (value && typeof value === 'object' && 'error' in value) throw value.error
        return value
      },
      () => {
        const s: unknown = stats()
        assert(
          s &&
            typeof s === 'object' &&
            'used_heap_size' in s &&
            typeof s.used_heap_size === 'number',
        )
        assert('externally_allocated_size' in s && typeof s.externally_allocated_size === 'number')
        return s.used_heap_size + s.externally_allocated_size
      },
    )
    return { ...result, versions: { ...result.versions, 'isolated-vm': pkg.version } }
  } catch (error) {
    const result = failure(error)
    if (/array buffer allocation failed/i.test(result.error.message))
      return {
        error: {
          code: 'ALLOCATION_FAILED',
          message: `${result.error.message} (isolated-vm limit ${memoryLimit} MB)`,
        },
      }
    return result
  } finally {
    if (!('isDisposed' in isolate && isolate.isDisposed)) isolate.dispose()
  }
}
