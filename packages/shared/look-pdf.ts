import type { Inspection, OpenView } from 'purejsimage/browser'
import type { PdfPages } from 'purejsimage/pdf-pages'
import { type Call, common, type LookAnswer, messageOf, pictureOf } from './look.ts'
import { type Area, LookProblem } from './look-request.ts'
import { fits, heightAt, widthFor } from './look-size.ts'
import {
  answerText,
  clean,
  count,
  describe,
  hiddenIn,
  inFields,
  listed,
  quoted,
  wayBack,
} from './look-text.ts'
import { type Place, placesIn, wordsPattern } from './look-words.ts'

type Pdf = NonNullable<Inspection['pdf']>
type Page = Pdf['pages'][number]

/** Letters below this height are hard to read in a drawn page, in pixels of the picture. */
const readable = 7
/** Larger letters say nothing more. */
const mostTimes = 40
const mostListed = 10

/**
 * Places on a page count pixels of this size. A scan keeps its own pixels. Another page is drawn at
 * the size that `purejsimage view` and `purejsimage text` use, 952 pixels wide for US Letter.
 */
function gridOf({ width, height, scan, scale }: Page) {
  const across = scan ? Math.max(1, Math.round(width * scale)) : widthFor(width, height)
  return { width: across, height: heightAt(width, height, across) }
}

function pageOf({ pages, pageCount }: Pdf, number: number) {
  const page = pages[number - 1]
  if (!page)
    throw new LookProblem(
      `This PDF has ${count(pageCount)} page${pageCount === 1 ? '' : 's'}. Set "page" to a number from 1 to ${pageCount}.`,
    )
  return page
}

function clipped({ x, y, width, height }: Area, grid: ReturnType<typeof gridOf>): Area {
  const left = Math.max(0, Math.floor(x))
  const top = Math.max(0, Math.floor(y))
  const right = Math.min(grid.width, Math.ceil(x + width))
  const lower = Math.min(grid.height, Math.ceil(y + height))
  if (right <= left || lower <= top)
    throw new LookProblem(
      `This zoom lies outside the page, which has ${grid.width} x ${grid.height} pixels here.`,
    )
  return { x: left, y: top, width: right - left, height: lower - top }
}

/** The library draws a page again for a zoom, so that small letters become sharp. */
async function drawPage(call: Call, paper: PdfPages, page: Page, zoom?: Area) {
  const { library, size, signal } = call
  const grid = gridOf(page)
  const area = zoom && clipped(zoom, grid)
  let times = 1
  if (area)
    while (times < mostTimes && fits(area.width * (times + 1), area.height * (times + 1), size))
      times++
  const full = heightAt(page.width, page.height, grid.width * times)
  const region = area &&
    times > 1 && {
      x: area.x * times,
      y: area.y * times,
      width: area.width * times,
      height: Math.min(area.height * times, full - area.y * times),
    }
  const drawn = await paper.draw(page.page, {
    width: grid.width * times,
    ...(region ? { region } : {}),
    signal,
  })
  const view = await library.openView(drawn, { ...size, signal })
  try {
    const shown = area && !region ? await view.zoom(area) : view.overview
    const small = Math.ceil(readable * Math.max(1, shown.scale))
    return {
      picture: pictureOf(shown),
      area: area ?? { x: 0, y: 0, ...grid },
      grid,
      position: region
        ? wayBack(
            [
              {
                x: `${region.x / times} + floor(px / ${times})`,
                y: `${region.y / times} + floor(py / ${times})`,
              },
            ],
            'the page',
          )
        : wayBack(shown.position, 'the page'),
      hidden: region
        ? `This part is drawn ${times} times larger than the page.`
        : `Not visible: letters smaller than about ${small} pixels of the page. "zoom" draws a part again at a larger size.`,
      // A note can hold a name from the file, such as that of a font.
      notes: drawn.notes.map(
        (note) => `${quoted(note.kind.replace(/\.$/u, ''), 80)} (${note.count})`,
      ),
    }
  } finally {
    await view.close()
  }
}

/** A page that consists of pictures keeps their pixels. */
async function openScan(call: Call, page: Page, zoom?: Area) {
  const { file, library, size, signal } = call
  const view: OpenView = await library.openView(file.input, {
    ...common(call),
    ...size,
    page: page.page,
    signal,
  })
  try {
    const shown = zoom ? await view.zoom(zoom) : view.overview
    return {
      picture: pictureOf(shown),
      area: shown.region,
      grid: { width: view.width, height: view.height },
      position: wayBack(shown.position, 'the scan'),
      hidden: `Not visible: ${hiddenIn(shown)}`,
      notes: view.notes.map((note) => clean(inFields(note), 160)),
    }
  } finally {
    await view.close()
  }
}

const openPaper = ({ file, library, options, signal }: Call) =>
  library.openPdfPages(file.input, {
    ...('words' in options && { words: options.words }),
    ...('hiddenWords' in options && { hiddenWords: options.hiddenWords }),
    ...(options.limits ? { limits: options.limits } : {}),
    signal,
  })

async function pagePicture(call: Call, page: Page, zoom?: Area, paper?: PdfPages) {
  if (page.scan) return openScan(call, page, zoom)
  if (paper) return drawPage(call, paper, page, zoom)
  const own = await openPaper(call)
  try {
    return await drawPage(call, own, page, zoom)
  } finally {
    own.close()
  }
}

export async function showPage(call: Call, info: Inspection, pdf: Pdf): Promise<LookAnswer> {
  const { request, options, name } = call
  const page = pageOf(pdf, request.page ?? 1)
  const { zoom } = request
  const { picture, area, grid, position, hidden, notes } = await pagePicture(call, page, zoom)
  const { firstDataset: first, count: figures } = page
  const which =
    request.page === undefined && pdf.pageCount > 1
      ? ` This is page 1, because the call has no "page".`
      : ''
  const part = zoom
    ? `x ${area.x} to ${area.x + area.width} and y ${area.y} to ${area.y + area.height} of`
    : 'All of'
  return {
    text: answerText([
      !zoom && `${describe(name, info)}${which}`,
      `Picture: ${picture.width} x ${picture.height} pixels. ${part} page ${page.page}${page.scan ? ', a scan,' : ''} with ${count(grid.width)} x ${count(grid.height)} pixels.`,
      hidden,
      position,
      !zoom && 'Zoom: call again with "page" and "zoom": [x, y, width, height] in these pixels.',
      !zoom &&
        (page.text || page.hiddenText
          ? 'Call with "find" to get words and numbers of this PDF as text, with their place.'
          : 'words' in options && options.words
            ? 'Call with "find" to search the picture for words. Check the result by eye.'
            : 'This page has no stored words, so "find" cannot search it.'),
      !zoom &&
        figures > 0 &&
        `Figures stored in this page: "dataset" ${first}${figures > 1 ? ` to ${first + figures - 1}` : ''}.`,
      ...drawingNotes(notes),
    ]),
    ...(options.pictures === false ? {} : { picture }),
  }
}

const drawingNotes = (notes: readonly string[]) =>
  notes.length
    ? [
        `Notes about the picture: ${notes.slice(0, 5).join('; ')}${notes.length > 5 ? ` and ${notes.length - 5} more` : ''}.`,
      ]
    : []

interface Found extends Place {
  readonly page: Page
  readonly recognized: boolean
  /** An exponent on this page can read as an ordinary digit, so 10² can be stored as 102. */
  readonly raised: boolean
}

/** A strip of the page with the rows above, because the heading of a column stands there. */
function around({ box }: Place, grid: ReturnType<typeof gridOf>): Area {
  const top = Math.max(0, Math.floor(box.y - 0.22 * grid.height))
  const lower = Math.min(grid.height, Math.ceil(box.y + box.height + 0.08 * grid.height))
  return { x: 0, y: top, width: grid.width, height: lower - top }
}

/** `3, 5 to 9 and 12`. */
function pageList(numbers: readonly number[]) {
  const runs: string[] = []
  for (let i = 0; i < numbers.length; i++) {
    const first = numbers[i] ?? 0
    while (numbers[i + 1] === (numbers[i] ?? 0) + 1) i++
    const last = numbers[i] ?? 0
    runs.push(first === last ? `${first}` : `${first} to ${last}`)
  }
  return runs.length > 12 ? `${runs.slice(0, 12).join(', ')} and more` : runs.join(', ')
}

/** Look for words in a PDF, and show the place when there is only one. */
export async function findWords(call: Call, info: Inspection, pdf: Pdf): Promise<LookAnswer> {
  const { request, name, signal, until, options } = call
  const { find = '' } = request
  const start = pageOf(pdf, request.page ?? 1).page
  const pattern = wordsPattern(find)
  const found: Found[] = []
  const onPages = new Set<number>()
  const readers = new Set<string>()
  const silent: number[] = []
  const unsure: number[] = []
  const read: number[] = []
  const failed: number[] = []
  let reason = ''
  let total = 0
  let last = start - 1
  const paper = await openPaper(call)
  try {
    for (const page of pdf.pages.slice(start - 1)) {
      if (last >= start && performance.now() > until) break
      last = page.page
      let text: Awaited<ReturnType<PdfPages['text']>>
      try {
        text = await paper.text(page.page, { width: gridOf(page).width, signal })
      } catch (error) {
        if (signal.aborted) throw error
        failed.push(page.page)
        reason ||= messageOf(error).replace(/\.$/u, '')
        continue
      }
      read.push(page.page)
      if ('readBy' in text && typeof text.readBy === 'string') readers.add(quoted(text.readBy, 80))
      if (!text.lines.length) silent.push(page.page)
      const notes = text.notes.join(' ')
      if (/unknown letter|character map/iu.test(notes)) unsure.push(page.page)
      const places = placesIn(text.lines, find, pattern)
      if (places.length) onPages.add(page.page)
      total += places.length
      for (const place of places.slice(0, mostListed - found.length))
        found.push({
          ...place,
          page,
          recognized: notes.includes('OCR'),
          raised: notes.includes('raised or lowered'),
        })
    }
    const words = JSON.stringify(clean(find))
    const all = read.length === pdf.pageCount
    const searched = all
      ? pdf.pageCount === 1
        ? 'The page was searched.'
        : `All ${count(pdf.pageCount)} pages were searched.`
      : `Page${read.length > 1 ? 's' : ''} ${pageList(read)} of ${count(pdf.pageCount)} ${read.length > 1 ? 'were' : 'was'} searched.`
    const rest =
      last < pdf.pageCount &&
      `The time limit stopped the search. Call again with "page": ${last + 1} to go on.`
    const scans =
      readers.size > 0 &&
      `Text recognition by ${[...readers].slice(0, 3).join(', ')} can miss or misread words. Check the picture.`
    const gaps = [
      silent.length > 0 &&
        `No stored words on page ${pageList(silent)}, such as a scan. Look at them with "page" if the answer can be there.`,
      failed.length > 0 &&
        `Page ${pageList(failed)} was not searched, because its words could not be read: ${quoted(reason, 200)}. Look at it with "page" if the answer can be there.`,
      unsure.length > 0 &&
        `Some letters on page ${pageList(unsure)} have no known character, so the search can miss words there.`,
    ]
    if (!read.length)
      return { text: answerText([`${name} was not searched.`, rest, ...gaps]), failed: true }
    const [first] = found
    if (!first)
      return {
        text: answerText([
          failed.length || scans
            ? `${words} was not found on the pages of ${name} that could be read. ${searched}`
            : `${words} is not in the stored words of ${name}. ${searched}`,
          scans,
          rest,
          ...gaps,
          'Try fewer words or another form of the number.',
        ]),
      }
    const lines = [
      ...new Set(
        found.map(
          (place) =>
            `Page ${place.page.page}, zoom ${listed(around(place, gridOf(place.page)))}: ${JSON.stringify(clean(place.line, 180))}`,
        ),
      ),
    ]
    const warnings = [
      scans,
      found.some((place) => place.recognized) &&
        'These words come from text recognition of a scan and can have mistakes. Compare them with the picture.',
      found.some((place) => place.joined) &&
        'A sign, brackets, another number or another unit stands next to this number in the file, so it can say something else. Read the stored line.',
      found.some((place) => place.raised) &&
        'Exponents and footnote numbers can look like ordinary digits in the stored lines. Check numbers in the picture.',
    ]
    const head = `${describe(name, info)} ${words} was found ${total === 1 ? 'once' : `${count(total)} times, on page ${pageList([...onPages])}`}. ${searched}`
    if (total > 1)
      return {
        text: answerText([
          head,
          rest,
          ...warnings,
          'Call again with "page" and "zoom" of the place that fits the task. The lines are:',
          ...lines,
          total > found.length &&
            `${count(total - found.length)} more are not listed. Add a word to "find".`,
          ...gaps,
        ]),
      }
    const { page, box } = first
    const shown = await pagePicture(call, page, around(first, gridOf(page)), paper)
    return {
      text: answerText([
        head,
        rest,
        ...warnings,
        ...lines,
        `The picture shows this part of page ${page.page}. The words are at ${listed(box)} in pixels of the page. A column heading can be higher up on the page.`,
        shown.position,
        ...gaps,
        ...drawingNotes(shown.notes),
      ]),
      ...(options.pictures === false ? {} : { picture: shown.picture }),
    }
  } finally {
    paper.close()
  }
}
