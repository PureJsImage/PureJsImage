import { invalidInput } from '../../errors.ts'
import type { CropOptions } from '../../pipeline.ts'
import type { ProgramStep } from '../check.ts'

/** Common models make a larger picture smaller, and small marks disappear. */
export const largestSide = 1568

export interface LookOptions {
  /** Longest side of each small picture in pixels, from 64 to 1024. Defaults to 320. */
  readonly panelSize?: number
  /**
   * Show only one step, one image pixel for each picture pixel: its number, or its name. 0 is the
   * opened image. With `region` alone, this is the last step.
   */
  readonly step?: number | string
  /** The part to show, in full-resolution pixels. At most 1,568 pixels a side. */
  readonly region?: Readonly<CropOptions>
  /**
   * After `compare`, one row for each place: the picture "with", this one turned and scaled to
   * match, and the difference. When no place is listed, it shows the strongest ones that were
   * rejected.
   */
  readonly sheet?: boolean
}

export interface LookPanel {
  /** 0 is the opened image. Steps count from 1. */
  readonly step: number
  readonly block: string
  readonly name?: string
  readonly caption: string
  /** Where the picture sits in the PNG. */
  readonly area: Readonly<CropOptions>
}

export function checkLook({ panelSize = 320, region, sheet, step }: LookOptions) {
  if (sheet !== undefined && typeof sheet !== 'boolean')
    throw invalidInput('Set "sheet" to true or false.')
  if (sheet && (region !== undefined || step !== undefined))
    throw invalidInput('Use "sheet" without "step" and "region".')
  if (!Number.isSafeInteger(panelSize) || panelSize < 64 || panelSize > 1024)
    throw invalidInput('Set panelSize to a whole number from 64 to 1024.')
  if (region === undefined) return
  const { x, y, width, height } = region
  for (const value of [x, y, width, height])
    if (!Number.isSafeInteger(value) || value < 0 || !width || !height)
      throw invalidInput('Set "region" to { x, y, width, height } in whole pixels.')
}

/** The steps up to the one that is shown. */
export function stepsUpTo(
  steps: readonly ProgramStep[],
  step: number | string | undefined,
): readonly ProgramStep[] {
  if (step === undefined) return steps
  const index = typeof step === 'number' ? step : steps.findIndex(({ name }) => name === step) + 1
  const found = typeof step === 'string' ? index > 0 : Number.isInteger(step) && step >= 0
  if (!found || index > steps.length) {
    const names = steps.flatMap(({ name }) => (name ? [`"${name}"`] : []))
    throw invalidInput(
      `There is no step ${typeof step === 'string' ? `"${step}"` : step}. Use 0 to ${steps.length}${names.length ? `, or ${names.join(', ')}` : ''}.`,
    )
  }
  return steps.slice(0, index)
}
