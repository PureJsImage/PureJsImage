/** The same numbers in each run and on each machine. */
export function random(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
  // Neighboring seeds start with neighboring numbers. The first ones are thrown away.
  for (let i = 0; i < 4; i++) next()
  const between = (low: number, high: number) => low + (high - low) * next()
  /** A whole number from `low` up to `high`, without `high`. */
  const whole = (low: number, high: number) => Math.floor(between(low, Math.max(low + 1, high)))
  function pick<T>(list: readonly T[]): T {
    const item = list[whole(0, list.length)]
    if (item === undefined) throw new Error('Nothing to pick from')
    return item
  }
  function shuffled<T>(list: readonly T[]): T[] {
    return list
      .map((item) => ({ item, key: next() }))
      .sort((a, b) => a.key - b.key)
      .map(({ item }) => item)
  }
  return { next, between, whole, pick, shuffled }
}
export type Random = ReturnType<typeof random>

/** 65,536 numbers with a mean of 0 and a deviation of 1, for noise. */
export const normals = (() => {
  const { next } = random(20261223)
  const values = new Float32Array(65536)
  for (let i = 0; i < values.length; i++)
    values[i] = Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next())
  return values
})()
