import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, expect } from 'vitest'
import { inputs } from './ci-bundles.ts'
import { startRecording } from './ci-record.ts'
import { record } from './ci-reuse.ts'

const file = expect.getState().testPath
const dir = process.env.PJI_RECORD
if (!file || !dir) throw new Error('Cannot identify the test to record')
const trace = startRecording(relative(process.cwd(), file), dir)
// Vitest skips afterAll when it skips a whole file. The log still has its reads.
trace.save(1)
// The runner read this before the test process started.
trace.add('vitest.config.ts')

// Vitest loads modules itself. Watch its map, because vi.resetModules() forgets the older ones.
let found = false
function load(id: unknown) {
  if (typeof id !== 'string') return trace.everything()
  let path = id.replace(/^mock:/u, '').split('?')[0] ?? ''
  if (path.startsWith('file:')) path = fileURLToPath(path)
  if (path === file) found = true
  if (path.startsWith('/')) trace.read(path)
}
const state: unknown = Reflect.get(globalThis, '__vitest_worker__')
const graph = record(state) && state.evaluatedModules
const modules = record(graph) && graph.idToModuleMap
if (modules instanceof Map) {
  for (const id of modules.keys()) load(id)
  modules.set = function (id: unknown, node: unknown) {
    load(id)
    return Map.prototype.set.call(this, id, node)
  }
}
afterAll(() => {
  if (!found || (trace.usedEsbuild() && inputs.size === 0)) trace.everything()
  for (const input of inputs) trace.read(input)
  trace.save(Math.ceil(performance.now()))
})
