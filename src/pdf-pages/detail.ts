import type { Area } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { fits, modelSize, type SizeOptions } from '../view/model-sizes.ts'
import { partOf } from '../view/open-view.ts'
import type { PdfPages } from './index.ts'

// A letter page at this width fits in 34 by 44 of the default model's 28 pixel squares.
export const pageWidth = 952

/** Use whole multiples of the text coordinates so a zoom starts at the exact requested pixel. */
export async function drawDetail(
  paper: PdfPages,
  number: number,
  zoom: Area,
  options: SizeOptions,
) {
  const page = paper.pages[number - 1]
  if (!page) throw invalidInput(`Choose a PDF page from 1 through ${paper.pages.length}.`)
  const rows = page.height * (pageWidth / page.width)
  const grid = { width: pageWidth, height: Math.ceil(rows - 1e-9) }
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
    height: Math.min(
      area.height * times,
      Math.ceil(page.height * ((pageWidth * times) / page.width) - 1e-9) - y,
    ),
  }
  const drawn = await paper.draw(number, { width: pageWidth * times, region })
  return { drawn, area, grid, times, region }
}
