import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { type CountRecipe, type CountTarget, planRegisteredSpectrum } from './counts.ts'
import { fitRegistration, type LandmarkFit } from './fit.ts'
import { type CoordinateFrame, coordinateFrame } from './frame.ts'
import type { planRegisteredRegion } from './region.ts'

type Region = ReturnType<typeof planRegisteredRegion>
function difference(first: Region, second: Region, signal?: AbortSignal) {
  const examples = []
  let count = 0
  for (const tile of first.masks(signal)) {
    for (let i = 0; i < tile.data.length; i++) {
      if (tile.data[i] && !second.contains(tile.x + i, tile.y)) {
        count++
        if (examples.length < 32) examples.push({ x: tile.x + i, y: tile.y })
      }
    }
  }
  return { count, examples }
}

/** Four one-at-a-time perturbations in detector pixels. No probability model. */
export async function landmarkSensitivity(
  from: CoordinateFrame,
  target: CountTarget,
  recipe: CountRecipe,
  fit: LandmarkFit,
  index: number,
  tolerance: number,
  options: AbortOptions = {},
) {
  const pair = fit.pairs[index]
  if (
    !pair ||
    !Number.isSafeInteger(index) ||
    (pair.role && pair.role !== 'fit') ||
    !Number.isFinite(tolerance) ||
    tolerance <= 0
  )
    throw invalidInput('Select an enabled training landmark and positive detector pixel tolerance')
  const to = coordinateFrame(target.dataset.descriptor, target.binding)
  const plan = (input: LandmarkFit) =>
    planRegisteredSpectrum(target, fitRegistration(from, to, input).registration, recipe)
  const base = plan(fit)
  const reference = await base.run(options)
  const trials: {
    axis: string
    delta: number
    included: number
    totals: typeof reference.totals
    added: ReturnType<typeof difference>
    removed: ReturnType<typeof difference>
  }[] = []
  for (const axis of ['x', 'y'] as const) {
    for (const delta of [-tolerance, tolerance]) {
      throwIfAborted(options.signal)
      const pairs = fit.pairs.slice()
      pairs[index] = { ...pair, to: { ...pair.to, [axis]: pair.to[axis] + delta } }
      const changed = plan({ ...fit, pairs })
      const { included, totals } = await changed.run(options)
      trials.push({
        axis,
        delta,
        included,
        totals,
        added: difference(changed.region, base.region, options.signal),
        removed: difference(base.region, changed.region, options.signal),
      })
    }
  }
  const range = reference.totals.map(({ name, counts }, i) => {
    const values = [counts, ...trials.map((t) => t.totals[i]?.counts)].filter(
      (v) => v !== null && v !== undefined,
    )
    return {
      name,
      minimum: values.length ? Math.min(...values) : null,
      maximum: values.length ? Math.max(...values) : null,
    }
  })
  return {
    index,
    tolerance,
    unit: 'destination pixels',
    reference: reference.totals,
    trials,
    range,
  }
}
