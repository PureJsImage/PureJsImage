import { selection } from '../copies/address.ts'
import { invalidInput } from '../errors.ts'
import { recordValue } from '../scientific/input-values.ts'
import type { Citation, CitedPixels, CitedRegion, CitedRole } from './types.ts'

export const mostRegions = 64
/** Letters of the words of one part. */
export const mostText = 2000
const mostNotes = 64
const mostName = 1024
/** Larger than any picture that opens. */
const mostSide = 2 ** 31

const roles: readonly CitedRole[] = ['place', 'label', 'row', 'heading', 'title', 'context']

const wrong = (what: string) =>
  invalidInput(`This citation is damaged: ${what}. Pass one of the "citations" that cite() gave.`)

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

function record(value: unknown, name: string) {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw wrong(`"${name}" must be an object`)
  return recordValue(value, `"${name}"`)
}
function text(value: unknown, name: string, most: number) {
  if (typeof value !== 'string' || value.length > most)
    throw wrong(`"${name}" must be a text of at most ${most} characters`)
  return value
}
function whole(value: unknown, name: string, least: number, most: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < least || value > most)
    throw wrong(`"${name}" must be a whole number from ${least} to ${most}`)
  return value
}
function hex(value: unknown, name: string, digits: number) {
  if (typeof value !== 'string' || value.length !== digits || !/^[\da-f]+$/u.test(value))
    throw wrong(`"${name}" must have ${digits} hexadecimal digits`)
  return value
}
function list(value: unknown, name: string, most: number): readonly unknown[] {
  if (!Array.isArray(value) || value.length > most)
    throw wrong(`"${name}" must be a list of at most ${most} entries`)
  return value
}
const optional = <T>(value: unknown, read: (value: unknown) => T) =>
  value === undefined || value === null ? undefined : read(value)

function pixelsOf(value: unknown): CitedPixels {
  const { sha256, fingerprint } = record(value, 'pixels')
  return {
    sha256: hex(sha256, 'pixels.sha256', 64),
    fingerprint: hex(fingerprint, 'pixels.fingerprint', 16),
  }
}

function regionOf(value: unknown, size: Citation['size']): CitedRegion {
  const region = record(value, 'regions')
  const role = roles.find((known) => known === region.role)
  if (!role) throw wrong(`the "role" of a region must be ${roles.join(', ')}`)
  const x = whole(region.x, 'x', 0, size.width - 1)
  const y = whole(region.y, 'y', 0, size.height - 1)
  const words = optional(region.text, (value) => text(value, 'text', mostText))
  const pixels = optional(region.pixels, pixelsOf)
  return {
    role,
    x,
    y,
    width: whole(region.width, 'width', 1, size.width - x),
    height: whole(region.height, 'height', 1, size.height - y),
    ...(words === undefined ? {} : { text: words }),
    ...(pixels ? { pixels } : {}),
  }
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
  const regions = list(given.regions, 'regions', mostRegions).map((region) =>
    regionOf(region, size),
  )
  if (regions[0]?.role !== 'place') throw wrong('the first region must have the role "place"')
  const { turn } = given
  if (turn !== undefined && turn !== 90 && turn !== 180 && turn !== 270)
    throw wrong('"turn" must be 90, 180 or 270')
  const name = optional(file.name, (value) => text(value, 'file.name', mostName))
  const find = optional(given.find, (value) => text(value, 'find', mostText))
  const range = optional(given.range, rangeOf)
  const picture = selection(given.picture)
  const { page, ...others } = picture
  const [extra] = [...Object.keys(others), ...(range ? ['range'] : [])]
  if (page !== undefined && extra) throw wrong(`a PDF page has no "${extra}"`)
  const madeBy = text(given.madeBy, 'madeBy', mostName)
  // A reader sees this name in the answer, so it cannot be any other text.
  if (!/^purejsimage \d{1,6}\.\d{1,6}\.\d{1,6}(?:-[a-z]{1,8}\.?\d{0,6})?$/u.test(madeBy))
    throw wrong('"madeBy" must be "purejsimage" and its version')
  return {
    citation: 1,
    file: {
      ...(name === undefined ? {} : { name }),
      bytes: whole(file.bytes, 'file.bytes', 0, Number.MAX_SAFE_INTEGER),
      sha256: hex(file.sha256, 'file.sha256', 64),
    },
    picture,
    size,
    regions,
    ...(find === undefined ? {} : { find }),
    ...(turn ? { turn } : {}),
    ...(range ? { range } : {}),
    notes: list(given.notes, 'notes', mostNotes).map((note) => text(note, 'notes', mostText)),
    madeBy,
  }
}
