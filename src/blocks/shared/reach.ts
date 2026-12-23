import type { Context, Layout } from '../step.ts'

/**
 * A radius counts full-resolution pixels. On a smaller level it is rounded to whole samples, and
 * below half a sample it does nothing.
 */
export function reachOf(radius: number, { factorX, factorY }: Layout) {
  const samples = (factor: number) =>
    factor > 1 ? (radius / factor < 0.5 ? 0 : Math.max(1, Math.round(radius / factor))) : radius
  return [samples(factorX), samples(factorY)] as const
}

export const skippedNote = ({ step, block }: Context, name: string, size: number) =>
  `Step ${step} (${block}) was skipped. Its ${name} of ${size} is less than half a pixel of the level that was read.`
