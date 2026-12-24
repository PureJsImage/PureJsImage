/** Limits of a picture. The defaults fit every current Claude and GPT model. */
export interface PictureSize {
  /** Longest side in pixels. Default 1568. */
  readonly maxEdge?: number
  /** Most tokens of one picture, at one token for 28 x 28 pixels. Default 1568. */
  readonly maxTokens?: number
}

const square = 28

export const tokensOf = (width: number, height: number) =>
  Math.ceil(width / square) * Math.ceil(height / square)

export const fits = (
  width: number,
  height: number,
  { maxEdge = 1568, maxTokens = 1568 }: PictureSize = {},
) => Math.max(width, height) <= maxEdge && tokensOf(width, height) <= maxTokens

/** The largest width at which a picture of this shape fits. */
export function widthFor(width: number, height: number, size: PictureSize = {}) {
  let across = size.maxEdge ?? 1568
  while (across > 1 && !fits(across, heightAt(width, height, across), size)) across--
  return across
}

/** The height of a drawn page, as the library rounds it. */
export const heightAt = (width: number, height: number, across: number) =>
  Math.ceil(height * (across / width) - 1e-9)
