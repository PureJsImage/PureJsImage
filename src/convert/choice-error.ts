import { ImageError, type ImageErrorCode } from '../errors.ts'
import type { ConvertRecipe } from './recipe.ts'

type ChoiceCode = Extract<ImageErrorCode, `CHOOSE_${string}`>

/** One possible answer. */
export type Choice =
  | {
      readonly dataset: number
      /** The name that the file gives it. */
      readonly name?: string
      readonly size?: readonly [width: number, height: number]
      /** The length of each axis that needs an index. */
      readonly axes: Readonly<Record<string, number>>
      /** What one value is measured in. */
      readonly unit?: string
    }
  | { readonly axes: readonly [string, string]; readonly size: readonly [number, number] }
  | { readonly axis: string; readonly length: number }
  | { readonly component: number; readonly kind: string }
  | { readonly reader: string }

/** The file holds several images. `suggested` is a complete recipe that would run. */
export class ChoiceError extends ImageError {
  declare readonly code: ChoiceCode
  readonly choices: readonly Choice[]
  readonly suggested: ConvertRecipe | undefined

  constructor(
    code: ChoiceCode,
    message: string,
    choices: readonly Choice[],
    suggested?: ConvertRecipe,
  ) {
    super(code, message)
    this.name = 'ChoiceError'
    this.choices = choices
    this.suggested = suggested
  }

  toJSON() {
    const { code, message, choices, suggested } = this
    return { code, message, choices, ...(suggested ? { suggested } : {}) }
  }
}
