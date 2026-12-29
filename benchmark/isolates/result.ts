// Shared by the local runner and the website. Keep this reader browser safe.
export const schema = 'purejsimage.runtime-matrix/1'
const statuses = [
  'ok',
  'wrong',
  'refused',
  'missing-capability',
  'failed',
  'timeout',
  'killed',
  'skipped',
  'untested',
] as const
export type Status = (typeof statuses)[number]
export type Pass = 'time' | 'memory'
export interface Artifact {
  bytes: number
  sha256: string
}
export interface Timing {
  loadMs: number | null
  firstMs: number | null
  warmMs: number[]
}
export const memoryKeys = [
  'processPeakRssBytes',
  'guestSampleBytes',
  'hostSampleBytes',
  'managedRequiredBytes',
  'cgroupPeakBytes',
] as const
export const cgroupKeys = ['cgroupMaxBytes', 'cgroupAnonBytes', 'cgroupFileBytes'] as const
export type Memory = Record<(typeof memoryKeys)[number], number | null> &
  Partial<Record<(typeof cgroupKeys)[number], number | null>>
type Fields = Record<string, string | number | boolean>
export interface Row {
  job: string
  mode: string
  trial: number
  pass: Pass
  status: Status
  expected: boolean
  reason: string | null
  location: 'local' | 'simulated' | 'deployed'
  api?: string
  destination?: string
  input: Artifact & { id: string }
  bundle?: Artifact & { path?: string; version?: string }
  settings?: Fields & { calls: number }
  check?: { kind: string; digest: string }
  versions?: Record<string, string>
  measurements?: Record<string, number>
  timing: Timing | null
  memory: Memory | null
  unavailable: Record<string, string>
}
export interface Result {
  schema: typeof schema
  label?: string
  configuration?: Fields
  rows: Row[]
}
export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
const text = (v: unknown) => typeof v === 'string' && v.trim().length > 0
const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const metric = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0
const fields = (v: unknown): v is Fields =>
  record(v) && Object.values(v).every((x) => text(x) || metric(x) || typeof x === 'boolean')
export function strings(v: unknown): v is Record<string, string> {
  return record(v) && Object.values(v).every(text)
}
function artifact(v: unknown) {
  return (
    record(v) && count(v.bytes) && typeof v.sha256 === 'string' && /^[a-f0-9]{64}$/.test(v.sha256)
  )
}
export function isTiming(v: unknown): v is Timing {
  return (
    record(v) &&
    (v.loadMs === null || metric(v.loadMs)) &&
    (v.firstMs === null || metric(v.firstMs)) &&
    Array.isArray(v.warmMs) &&
    v.warmMs.every(metric)
  )
}
export function isMemory(v: unknown): v is Memory {
  return (
    record(v) &&
    memoryKeys.every((k) => v[k] === null || count(v[k])) &&
    cgroupKeys.every(
      (k) => v[k] === undefined || v[k] === null || (metric(v[k]) && Number.isSafeInteger(v[k])),
    )
  )
}
const splitKeys = ['splitInMs', 'splitRunMs', 'splitOutMs'] as const
export function measurements(v: unknown): v is Record<string, number> {
  if (
    !record(v) ||
    !Object.entries(v).every(
      ([key, x]) => metric(x) && (!key.endsWith('Bytes') || Number.isSafeInteger(x)),
    )
  )
    return false
  // The three steps lie inside their total. Allow for rounding.
  if (v.splitMs === undefined) return splitKeys.every((key) => v[key] === undefined)
  return splitKeys.reduce((sum, key) => sum + Number(v[key]), 0) <= Number(v.splitMs) + 1e-6
}
function isRow(r: unknown): r is Row {
  if (
    !record(r) ||
    !text(r.job) ||
    !text(r.mode) ||
    !count(r.trial) ||
    (r.pass !== 'time' && r.pass !== 'memory') ||
    !statuses.some((x) => x === r.status) ||
    typeof r.expected !== 'boolean' ||
    (r.status === 'ok' ? r.reason !== null : !text(r.reason)) ||
    (r.location !== 'local' && r.location !== 'simulated' && r.location !== 'deployed') ||
    !record(r.input) ||
    !artifact(r.input) ||
    !text(r.input.id) ||
    !strings(r.unavailable)
  )
    return false
  if (
    r.status === 'ok' &&
    (!r.bundle ||
      !r.settings ||
      !r.check ||
      !r.timing ||
      !r.memory ||
      !text(r.api) ||
      !text(r.destination))
  )
    return false
  return (
    (r.api === undefined || text(r.api)) &&
    (r.destination === undefined || text(r.destination)) &&
    (r.bundle === undefined ||
      (record(r.bundle) &&
        artifact(r.bundle) &&
        (r.bundle.path === undefined || text(r.bundle.path)) &&
        (r.bundle.version === undefined || text(r.bundle.version)))) &&
    (r.settings === undefined ||
      (record(r.settings) && fields(r.settings) && count(r.settings.calls))) &&
    (r.check === undefined || (record(r.check) && text(r.check.kind) && text(r.check.digest))) &&
    (r.versions === undefined || strings(r.versions)) &&
    (r.measurements === undefined || measurements(r.measurements)) &&
    (r.timing === null || isTiming(r.timing)) &&
    (r.memory === null || isMemory(r.memory))
  )
}
export function readResult(value: unknown): Result {
  if (!record(value) || value.schema !== schema || !Array.isArray(value.rows))
    throw Error('Expected a runtime matrix version 1 file with rows.')
  const { label, configuration } = value
  if (label !== undefined && (typeof label !== 'string' || !text(label)))
    throw Error('Invalid run label.')
  if (configuration !== undefined && !fields(configuration))
    throw Error('Invalid run configuration.')
  const rows: Row[] = []
  for (const row of value.rows) {
    if (!isRow(row)) throw Error(`Invalid runtime matrix row ${rows.length + 1}.`)
    rows.push(row)
  }
  return { schema, ...(label && { label }), ...(configuration && { configuration }), rows }
}
