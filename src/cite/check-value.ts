import type { MeasurementRequest } from '../analysis/measurements/request.ts'
import type { Program } from '../programs/types.ts'
import { hex, list, optional, record, text, whole, wrong } from './fields.ts'
import type { CitedMeasurement, CitedValue } from './types.ts'

const mostText = 256
const mostFiles = 8

/** A copy without anything that is not JSON. What calculates checks the rest. */
function plain(value: unknown, name: string): object {
  try {
    return JSON.parse(JSON.stringify(record(value, name)))
  } catch {
    throw wrong(`"${name}" must be a JSON object`)
  }
}
const isProgram = (value: object): value is Program =>
  'version' in value && value.version === 1 && 'steps' in value && Array.isArray(value.steps)
const isRequest = (value: object): value is MeasurementRequest =>
  'operation' in value && (value.operation === 'peak-ratio' || value.operation === 'ndvi')

function programOf(value: unknown): Program {
  const program = plain(value, 'value.program')
  if (!isProgram(program)) throw wrong('"value.program" must have "version": 1 and "steps"')
  return program
}
function requestOf(value: unknown): MeasurementRequest {
  const request = plain(value, 'value.request')
  if (!isRequest(request)) throw wrong('"value.request" must be a peak ratio or an NDVI')
  return request
}

/** A whole number that JavaScript cannot hold is a text. */
function numberOf(value: unknown, name: string) {
  if (typeof value === 'string' && /^-?\d{1,20}$/u.test(value)) return value
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw wrong(`"${name}" must be a finite number`)
  return value
}
const count = (value: unknown, name: string) => whole(value, name, 0, Number.MAX_SAFE_INTEGER)

function samplesOf(value: unknown) {
  const { valid, missing, sha256 } = record(value, 'value.samples')
  const hash = optional(sha256, (value) => hex(value, 'value.samples.sha256', 64))
  return {
    valid: count(valid, 'value.samples.valid'),
    missing: count(missing, 'value.samples.missing'),
    ...(hash ? { sha256: hash } : {}),
  }
}

function fileOf(value: unknown): NonNullable<CitedMeasurement['files']>[number] {
  const { id, bytes, sha256 } = record(value, 'value.files')
  return {
    id: text(id, 'value.files.id', mostText),
    bytes: count(bytes, 'value.files.bytes'),
    sha256: hex(sha256, 'value.files.sha256', 64),
  }
}

/** Read the number of a citation. Whether it is true only the file can tell. */
export function readValue(given: unknown): CitedValue {
  const fields = record(given, 'value')
  const { kind } = fields
  const unit = optional(fields.unit, (value) => text(value, 'value.unit', mostText))
  const number = {
    value: numberOf(fields.value, 'value.value'),
    ...(unit === undefined ? {} : { unit }),
  }
  if (kind === 'words') return { kind, ...number }
  if (kind === 'sample') {
    const stored = optional(fields.stored, (value) => numberOf(value, 'value.stored'))
    return { kind, ...number, ...(stored === undefined ? {} : { stored }) }
  }
  if (kind === 'mean' || kind === 'minimum' || kind === 'maximum')
    return { kind, ...number, samples: samplesOf(fields.samples) }
  if (kind === 'peak-ratio' || kind === 'ndvi') {
    const { valid, missing } = samplesOf(fields.samples)
    const files = optional(fields.files, (value) => list(value, 'value.files', mostFiles))
    return {
      kind,
      ...number,
      samples: { valid, missing },
      request: requestOf(fields.request),
      ...(files ? { files: files.map(fileOf) } : {}),
    }
  }
  if (kind !== 'table') throw wrong('"value.kind" is none that this version knows')
  const column = optional(fields.column, (value) => text(value, 'value.column', mostText))
  const object = optional(fields.object, (value) => count(value, 'value.object'))
  return {
    kind,
    ...number,
    ...(column === undefined ? {} : { column }),
    ...(object === undefined ? {} : { object }),
    rows: count(fields.rows, 'value.rows'),
    program: programOf(fields.program),
  }
}
