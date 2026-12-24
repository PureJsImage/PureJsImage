import { invalidInput } from '../errors.ts'

/** The largest picture that a model takes as it is. It makes a larger one smaller. */
export interface ModelSize {
  /** Longest side in pixels. */
  readonly maxEdge: number
  readonly maxTokens: number
  /** Side of the squares that are counted. */
  readonly square: number
  /** Tokens for each square. */
  readonly each: number
}

/**
 * What the vendors wrote on 2026-12-22. Change the date together with the numbers.
 *
 * - https://platform.claude.com/docs/en/build-with-claude/vision
 * - https://developers.openai.com/api/docs/guides/images-vision, with `detail` set to `high`
 */
const sizes = {
  /** Every Claude model takes this size. Models before 4.7 take no larger one. */
  claude: { maxEdge: 1568, maxTokens: 1568, square: 28, each: 1 },
  /** Claude 4.7 and later. */
  newerClaude: { maxEdge: 2576, maxTokens: 4784, square: 28, each: 1 },
  /** GPT-5.2 and later. The limit is 2,500 squares, and each one costs 1.2 tokens. */
  gpt: { maxEdge: 2048, maxTokens: 3000, square: 32, each: 1.2 },
} as const satisfies Record<string, ModelSize>

function sizeFor(model: string): ModelSize {
  if (model === 'claude' || model === 'gpt') return sizes[model]
  // The version comes after the family, and before it in older names. A date has more digits.
  const claude = /(?:^|\.)claude-(?:[a-z]+-)?(\d+)(?:[-.](\d{1,2}))?(?!\d)/u.exec(model)
  if (claude) {
    const version = Number(claude[1]) + Number(claude[2] ?? 0) / 100
    return version >= 4.07 ? sizes.newerClaude : sizes.claude
  }
  const gpt = /^gpt-(\d+)(?:\.(\d+))?(?!\d)/u.exec(model)
  if (gpt && Number(gpt[1]) + Number(gpt[2] ?? 0) / 100 >= 5.02) return sizes.gpt
  throw invalidInput(
    `The size limits of "${model}" are not known here. Use "claude", "gpt", or a full name such as "claude-opus-5-6" or "gpt-5.6-sol". For another model, leave out "for" and set "maxEdge" and "maxTokens" to its limits.`,
  )
}

export interface SizeOptions {
  /**
   * The model that will look at the pictures. `claude` and `gpt` give a size that all current models
   * of that name take. A full name, such as `claude-opus-5-6`, can allow a larger one. The
   * default is `claude`, which is also small enough for GPT models.
   */
  readonly for?: string
  /** Longest side of a picture in pixels, in place of the limit of the model. */
  readonly maxEdge?: number
  /** Most tokens of a picture, in place of the limit of the model. */
  readonly maxTokens?: number
}

const isCount = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0

export function modelSize({ for: model = 'claude', maxEdge, maxTokens }: SizeOptions): ModelSize {
  if (typeof model !== 'string') throw invalidInput('Set "for" to the name of a model.')
  if (maxEdge !== undefined && (!isCount(maxEdge) || maxEdge < 64 || maxEdge > 8192))
    throw invalidInput('Set "maxEdge" to a whole number from 64 to 8192.')
  if (maxTokens !== undefined && (!isCount(maxTokens) || maxTokens < 16 || maxTokens > 65_536))
    throw invalidInput('Set "maxTokens" to a whole number from 16 to 65536.')
  const known = sizeFor(model)
  return { ...known, maxEdge: maxEdge ?? known.maxEdge, maxTokens: maxTokens ?? known.maxTokens }
}

/** An estimate from the rule of the vendor. A model or its price list can count otherwise. */
export const tokensOf = (width: number, height: number, { square, each }: ModelSize) =>
  Math.ceil(Math.ceil(width / square) * Math.ceil(height / square) * each)

export const fits = (width: number, height: number, size: ModelSize) =>
  Math.max(width, height) <= size.maxEdge && tokensOf(width, height, size) <= size.maxTokens

/** The side of the largest square that fits. */
export function largestSquare(size: ModelSize) {
  let side = size.square * Math.floor(Math.sqrt(size.maxTokens / size.each))
  while (side > 1 && !fits(side, side, size)) side--
  return side
}
