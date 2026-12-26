import type { Area } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { fits, modelSize, type SizeOptions } from '../view/model-sizes.ts'
import { pageGrid, pageHeight } from '../view/page-grid.ts'
import { partOf } from '../view/part.ts'
import type { PdfPages } from './index.ts'

/** The commands use this width as the grid for word boxes and zoom. */
export const pageWidth = (paper: PdfPages, number: number) => pageGrid(pageOf(paper, number)).width
function pageOf({ pages }: PdfPages, number: number) {
  const page = pages[number - 1]
  if (!page) throw invalidInput(`Choose a PDF page from 1 through ${pages.length}.`)
  return page
}

/** Use whole multiples of the text coordinates so a zoom starts at the exact requested pixel. */
export async function drawDetail(
  paper: PdfPages,
  number: number,
  zoom: Area,
  options: SizeOptions,
) {
  const page = pageOf(paper, number)
  const grid = pageGrid(page)
  const { width } = grid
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
