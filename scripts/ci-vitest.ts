import { relative } from 'node:path'
import { afterAll, expect } from 'vitest'
import { inputs } from './ci-bundles.ts'
import { startRecording } from './ci-record.ts'
import { record } from './ci-reuse.ts'

const file = expect.getState().testPath
const dir = process.env.PJI_RECORD
if (!file || !dir) throw new Error('Cannot identify the test to record')
const trace = startRecording(relative(process.cwd(), file), dir)
let finished = false
function finish() {
  if (finished) return
  finished = true
  const state: unknown = Reflect.get(globalThis, '__vitest_worker__')
  const graph = record(state) && state.evaluatedModules
  const modules = record(graph) && graph.idToModuleMap
  if (!(modules instanceof Map)) trace.fallback()
  else {
    let found = false
    for (const entry of modules.values()) {
      if (!record(entry)) {
        trace.fallback()
        continue
      }
      if (!entry.evaluated && !entry.promise) continue
      const path = entry.file ?? entry.id
      if (typeof path !== 'string') {
        trace.fallback()
        continue
      }
      if (path === file) found = true
      if (path.startsWith('/')) trace.read(path.split('?')[0])
    }
    if (!found) trace.fallback()
  }
  if (trace.usedEsbuild() && inputs.size === 0) trace.fallback()
  for (const input of inputs) trace.read(input)
  trace.save(Math.ceil(performance.now()))
}
afterAll(finish)
// A file with only skipped tests still loads its imports.
process.once('exit', finish)
