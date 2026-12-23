import type { Area } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { fits, modelSize, type SizeOptions } from '../view/model-sizes.ts'
import { partOf } from '../view/open-view.ts'
import type { PdfPages } from './index.ts'

/**
 * The largest width at which the default model gets the whole page without a resize: 952 pixels for
 * US Letter and 924 for A4. The commands use it as the grid for word boxes and zoom.
 */
export function pageWidth(paper: PdfPages, number: number) {
  const page = pageOf(paper, number)
  const size = modelSize({})
  let width = size.maxEdge
  while (width > 1 && !fits(width, pageHeight(page, width), size)) width--
  return width
}
function pageOf({ pages }: PdfPages, number: number) {
  const page = pages[number - 1]
  if (!page) throw invalidInput(`Choose a PDF page from 1 through ${pages.length}.`)
  return page
}
const pageHeight = (page: { width: number; height: number }, width: number) =>
  Math.ceil(page.height * (width / page.width) - 1e-9)

/** Use whole multiples of the text coordinates so a zoom starts at the exact requested pixel. */
export async function drawDetail(
  paper: PdfPages,
  number: number,
  zoom: Area,
  options: SizeOptions,
) {
  const page = pageOf(paper, number)
  const width = pageWidth(paper, number)
  const grid = { width, height: pageHeight(page, width) }
  const area = partOf(zoom, grid)
  const size = modelSize(options)
  let times = 1
  while (times < 800 && fits(area.width * (times + 1), area.height * (times + 1), size)) times++
  if (times === 1) return
  const y = area.y * times
  const region = {
    x: area.x * times,
    y,
    width: area.width * times,
    height: Math.min(area.height * times, pageHeight(page, width * times) - y),
  }
  const drawn = await paper.draw(number, { width: width * times, region })
  return { drawn, area, grid, times, region }
}
