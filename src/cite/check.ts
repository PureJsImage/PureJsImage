import { selection } from '../copies/address.ts'
import { invalidInput } from '../errors.ts'
import { normalizeOperationJsonObject } from '../json-value.ts'
import { recordValue } from '../scientific/input-values.ts'
import { readValue } from './check-value.ts'
import { hex, list, optional, record, text, whole, wrong } from './fields.ts'
import type { Citation, CitedPixels, CitedRegion, CitedRole } from './types.ts'

export const mostRegions = 64
/** Letters of the words of one part. */
export const mostText = 2000
const mostNotes = 64
/** The same as for the options of `cite`. */
export const mostNames = 8
export const mostQuestion = 400
const mostName = 1024
/** Larger than any picture that opens. */
const mostSide = 2 ** 31

const roles: readonly CitedRole[] = ['place', 'label', 'row', 'heading', 'title', 'context']

/** Larger than a citation with the most parts and the longest words. */
const mostJson = 2 ** 20

const none = (why: string) =>
  invalidInput(`This is no citation. ${why} Pass one of the "citations" that cite() gave.`)

function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return value
  if (value.length > mostJson) throw none('The text is too long for one.')
  try {
    return JSON.parse(value)
  } catch {
    throw none('The text is not JSON.')
  }
}

function pixelsOf(value: unknown): CitedPixels {
  const { sha256, fingerprint } = record(value, 'pixels')
  return {
    sha256: hex(sha256, 'pixels.sha256', 64),
    fingerprint: hex(fingerprint, 'pixels.fingerprint', 16),
  }
}

export const sourcePage = (part: CitedRegion & { readonly page?: number }) => part.page

function regionOf(value: unknown, size: Citation['size'], page: number | undefined): CitedRegion {
  const region = record(value, 'regions')
  const role = roles.find((known) => known === region.role)
  if (!role) throw wrong(`the "role" of a region must be ${roles.join(', ')}`)
  const earlier = optional(region.page, (value) => {
    if (!page || page < 2 || role === 'place' || role === 'row')
      throw wrong('only a name on an earlier PDF page can have a "page"')
    return whole(value, 'regions.page', 1, page - 1)
  })
  // The earlier page can have a different size. Check its bounds when the PDF is open.
  if (earlier) size = { width: mostSide, height: mostSide }
  const x = whole(region.x, 'x', 0, size.width - 1)
  const y = whole(region.y, 'y', 0, size.height - 1)
  const words = optional(region.text, (value) => text(value, 'text', mostText))
  const pixels = optional(region.pixels, pixelsOf)
  return {
    role,
    ...(earlier ? { page: earlier } : {}),
    x,
    y,
    width: whole(region.width, 'width', 1, size.width - x),
    height: whole(region.height, 'height', 1, size.height - y),
    ...(words === undefined ? {} : { text: words }),
    ...(pixels ? { pixels } : {}),
  }
}

/** One name, or the names from the outer one to the inner one. */
function namesOf(value: unknown, name: string) {
  if (!Array.isArray(value)) return text(value, name, mostQuestion)
  if (!value.length) throw wrong(`"${name}" must have a name`)
  return list(value, name, mostNames).map((one) => text(one, name, mostQuestion))
}

function rangeOf(value: unknown): readonly [number, number] {
  const [low, high] = list(value, 'range', 2)
  if (typeof low !== 'number' || typeof high !== 'number' || low === high)
    throw wrong('"range" must have two different numbers')
  if (!Number.isFinite(low) || !Number.isFinite(high)) throw wrong('"range" must be finite')
  return [low, high]
}

/** The names of the fields that are given and were not read. A `null` says nothing. */
function unread(given: unknown, read: unknown): readonly string[] {
  if (typeof given !== 'object' || given === null || typeof read !== 'object' || read === null)
    return []
  const known = new Map(Object.entries(read))
  return Object.entries(given).flatMap(([name, value]) =>
    value === null || value === undefined
      ? []
      : known.has(name)
        ? unread(value, known.get(name))
        : [name],
  )
}

/**
 * Read a citation, or its JSON, without the file it is about. It comes from a file or another
 * program, so every field is checked. Whether it is true only the file can tell.
 */
export const checkCitation = (value: unknown): Citation => readCitation(value).citation

/** The same, with the names of the fields that this version does not know. */
export function readCitation(value: unknown) {
  const input = parsed(value)
  const citation = citationOf(input)
  return { citation, unknown: [...new Set(unread(input, citation))] }
}

function citationOf(input: unknown): Citation {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    throw none('A citation is an object.')
  const given = recordValue(input, 'A citation')
  if (Array.isArray(given.citations)) throw none('It is a whole answer of cite().')
  if (typeof given.citation !== 'number') throw none('It has no "citation": 1.')
  if (given.citation !== 1)
    throw wrong(
      given.citation > 1
        ? 'a newer version of purejsimage made it, so install that version'
        : '"citation" must be 1',
    )
  const file = record(given.file, 'file')
  const grid = record(given.size, 'size')
  const size = {
    width: whole(grid.width, 'size.width', 1, mostSide),
    height: whole(grid.height, 'size.height', 1, mostSide),
  }
  const picture = selection(given.picture)
  const regions = list(given.regions, 'regions', mostRegions).map((region) =>
    regionOf(region, size, picture.page),
  )
  if (regions[0]?.role !== 'place') throw wrong('the first region must have the role "place"')
  const { turn } = given
  if (turn !== undefined && turn !== 90 && turn !== 180 && turn !== 270)
    throw wrong('"turn" must be 90, 180 or 270')
  const name = optional(file.name, (value) => text(value, 'file.name', mostName))
  const find = optional(given.find, (value) => text(value, 'find', mostText))
  const row = optional(given.row, (value) => namesOf(value, 'row'))
  const heading = optional(given.heading, (value) => namesOf(value, 'heading'))
  if (find !== undefined && (row !== undefined || heading !== undefined))
    throw wrong('it has "find", so it cannot have "row" or "heading"')
  if (regions.some(sourcePage) && row === undefined && heading === undefined)
    throw wrong('a name from an earlier page needs "row" or "heading"')
  const range = optional(given.range, rangeOf)
  const value = optional(given.value, readValue)
  const { page, ...others } = picture
  const [extra] = [...Object.keys(others), ...(range ? ['range'] : [])]
  if (page !== undefined && extra) throw wrong(`a PDF page has no "${extra}"`)
  const madeBy = text(given.madeBy, 'madeBy', mostName)
  // A reader sees this name in the answer, so it cannot be any other text.
  if (!/^purejsimage \d{1,6}\.\d{1,6}\.\d{1,6}(?:-[a-z]{1,8}\.?\d{0,6})?$/u.test(madeBy))
    throw wrong('"madeBy" must be "purejsimage" and its version')
  return {
    citation: 1,
    ...(given.spectrum === undefined
      ? {}
      : {
          spectrum: normalizeOperationJsonObject(given.spectrum, {
            maxDepth: 8,
            maxInspectedValues: 18000,
          }),
        }),
    file: {
      ...(name === undefined ? {} : { name }),
      bytes: whole(file.bytes, 'file.bytes', 0, Number.MAX_SAFE_INTEGER),
      sha256: hex(file.sha256, 'file.sha256', 64),
    },
    picture,
    size,
    regions,
    ...(value ? { value } : {}),
    ...(find === undefined ? {} : { find }),
    ...(row === undefined ? {} : { row }),
    ...(heading === undefined ? {} : { heading }),
    ...(turn ? { turn } : {}),
    ...(range ? { range } : {}),
    notes: list(given.notes, 'notes', mostNotes).map((note) => text(note, 'notes', mostText)),
    madeBy,
  }
}
