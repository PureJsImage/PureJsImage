import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

// Omit [2, 2, 2, 3] in the generated peak array. The preceding mass
// at [2, 2, 2, 2] has measured zeros. Leave every other chunk intact.
export function sparseFibtof() {
  const data = readFileSync('tests/fixtures/scientific-containers/fibtof.h5')
  // The fixture has one classic chunk B-tree leaf, 48 entries and a final upper key.
  const tree = data.lastIndexOf('TREE')
  assert(tree >= 512 && data.readUInt16LE(tree + 6) === 48)
  const last = tree + 24 + 47 * 56
  data.writeUInt16LE(47, tree + 6)
  data.copyWithin(last, last + 56, last + 56 + 48)
  const previous = last - 56
  const zeros = deflateSync(new Uint8Array(16))
  assert(zeros.length <= data.readUInt32LE(previous))
  data.writeUInt32LE(zeros.length, previous)
  data.set(zeros, 512 + Number(data.readBigUInt64LE(previous + 48)))
  return data
}
