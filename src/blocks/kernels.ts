import { invalidInput } from '../errors.ts'
import type { builtIn } from './check.ts'
import type { Connect } from './step.ts'

type Kernel = Promise<{ readonly connect: Connect }>
/** Load the loops of a step by its name. */
export type LoadStep = (block: string) => Kernel

const kernels: Record<keyof typeof builtIn, () => Kernel> = {
  blur: () => import('./blur/kernel.ts'),
  calculate: () => import('./calculate/kernel.ts'),
  compare: () => import('./compare/kernel.ts'),
  component: () => import('./component/kernel.ts'),
  despeckle: () => import('./despeckle/kernel.ts'),
  evenLight: () => import('./evenLight/kernel.ts'),
  expect: () => import('./expect/kernel.ts'),
  fillHoles: () => import('./fillHoles/kernel.ts'),
  flip: () => import('./flip/kernel.ts'),
  gray: () => import('./gray/kernel.ts'),
  keep: () => import('./keep/kernel.ts'),
  mask: () => import('./mask/kernel.ts'),
  match: () => import('./match/kernel.ts'),
  matchColor: () => import('./matchColor/kernel.ts'),
  median: () => import('./median/kernel.ts'),
  merge: () => import('./merge/kernel.ts'),
  montage: () => import('./montage/kernel.ts'),
  morphology: () => import('./morphology/kernel.ts'),
  objects: () => import('./objects/kernel.ts'),
  outline: () => import('./outline/kernel.ts'),
  overlay: () => import('./overlay/kernel.ts'),
  pageFacts: () => import('./pageFacts/kernel.ts'),
  project: () => import('./project/kernel.ts'),
  rectify: () => import('./rectify/kernel.ts'),
  region: () => import('./region/kernel.ts'),
  removeBorders: () => import('./removeBorders/kernel.ts'),
  resize: () => import('./resize/kernel.ts'),
  rotate: () => import('./rotate/kernel.ts'),
  scaleBar: () => import('./scaleBar/kernel.ts'),
  sharpen: () => import('./sharpen/kernel.ts'),
  split: () => import('./split/kernel.ts'),
  statistics: () => import('./statistics/kernel.ts'),
  straighten: () => import('./straighten/kernel.ts'),
  subtractBackground: () => import('./subtractBackground/kernel.ts'),
  text: () => import('./text/kernel.ts'),
  threshold: () => import('./threshold/kernel.ts'),
}

/** The loops of every built-in step. Each file loads when a program uses it. */
export const loadStep: LoadStep = (block) => {
  const load = new Map(Object.entries(kernels)).get(block)
  if (!load) throw invalidInput(`There is no step "${block}".`)
  return load()
}
