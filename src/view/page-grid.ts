import { fits, modelSize } from './model-sizes.ts'

export interface Size {
  readonly width: number
  readonly height: number
}

/**
 * The largest size at which the default model gets a whole PDF page without a resize: 952 x 1232
 * pixels for US Letter and 924 x 1307 for A4. Places on a page count in these pixels, in `view`,
 * `text`, `cite` and `inspect`.
 */
export function pageGrid(page: Size): Size {
  const size = modelSize({})
  let width = size.maxEdge
  while (width > 1 && !fits(width, pageHeight(page, width), size)) width--
  return { width, height: pageHeight(page, width) }
}
/** The height of a page that is drawn at this width. */
export const pageHeight = (page: Size, width: number) =>
  Math.ceil(page.height * (width / page.width) - 1e-9)
