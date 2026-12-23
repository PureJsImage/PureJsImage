import type { OperationJsonObject } from '../../json-value.ts'

// The website worker watches one comparison. Its callback goes away with that chain.
export const comparisonProgress = new WeakMap<
  OperationJsonObject,
  (step: 'measure' | 'draw') => void
>()
