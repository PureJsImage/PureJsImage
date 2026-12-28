import assert from 'node:assert/strict'
import { isUint8Array } from 'node:util/types'
import { constants, createContext, runInContext, SourceTextModule } from 'node:vm'

export const globals = {
  empty: {},
  thumbnail: {},
  page: { TextDecoder, CompressionStream, AbortController, AbortSignal, structuredClone },
  cite: { TextDecoder, CompressionStream },
  plane: { Blob, DecompressionStream },
  command: { TextDecoder, TextEncoder, AbortController, AbortSignal, CompressionStream },
}

// A compatibility check for trusted code. A Node context gives no security boundary.
export async function load(code: string, input: Uint8Array, supplied?: object) {
  const context = supplied && createContext(constants.DONT_CONTEXTIFY)
  let file = input
  if (context) {
    for (const key of ['console', 'WebAssembly', 'Intl'])
      assert(Reflect.deleteProperty(context, key))
    Object.assign(context, supplied)
    // instanceof must see the reader's own Uint8Array.
    const bytes: unknown = runInContext(`new Uint8Array(${input.length})`, context)
    assert(isUint8Array(bytes))
    bytes.set(input)
    file = bytes
  }
  const module = new SourceTextModule(code, { context })
  await module.link(() => {
    throw Error('Bundle all imports before loading the module')
  })
  await module.evaluate()
  const exports: unknown = module.namespace
  assert(exports && typeof exports === 'object')
  return { exports, file }
}
