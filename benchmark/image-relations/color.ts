// Pipe the rows to an independent CIEDE2000 implementation for comparison.
import { deltaE2000 } from '../../src/blocks/compare/color.ts'

let seed = 73119
const next = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 4294967296
}
for (let i = 0; i < 1000; i++) {
  const pair = [
    100 * next(),
    200 * next() - 100,
    200 * next() - 100,
    100 * next(),
    200 * next() - 100,
    200 * next() - 100,
  ] as const
  console.log(...pair, deltaE2000(...pair))
}
