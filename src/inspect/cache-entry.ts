import type { CollectionSource, InventoryEntry } from './collection.ts'

type Fields = Record<string, unknown>
function fields(value: unknown, keys: string): value is Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const allowed = keys.split(' ')
  return Object.keys(value).every((key) => allowed.includes(key))
}
const list = (v: unknown, limit: number, check: (val: unknown) => boolean) =>
  Array.isArray(v) && v.length <= limit && v.every(check)
const number = (n: unknown) => typeof n === 'number' && Number.isFinite(n)
const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const short = (s: unknown) => typeof s === 'string' && s.length <= 256 && !/[\p{Cc}]/u.test(s)
const oneOf = (s: unknown, words: string) => typeof s === 'string' && words.split(' ').includes(s)
const optional = (value: unknown, check: (val: unknown) => boolean) =>
  value === undefined || check(value)
const range = (x: unknown) => Array.isArray(x) && x.length === 2 && x.every(number) && x[0] <= x[1]
const marker = (v: unknown) => number(v) || short(v)

function axis(value: unknown) {
  if (
    !fields(value, 'id length kind unit channelUnits direction calibration coordinates') ||
    !short(value.id) ||
    !count(value.length) ||
    !oneOf(value.kind, 'space time channel spectral reciprocal-space angle index other') ||
    !optional(value.unit, short) ||
    !optional(value.channelUnits, (v) => list(v, 16, (u) => u === null || short(u))) ||
    !optional(value.direction, (v) => oneOf(v, 'north east up')) ||
    !optional(value.calibration, (v) =>
      list(v, 4, (k) => oneOf(k, 'embedded sidecar derived format-default')),
    )
  )
    return false
  const c = value.coordinates
  return (
    (fields(c, 'type') && oneOf(c.type, 'index labels')) ||
    (fields(c, 'type origin step') && c.type === 'linear' && number(c.origin) && number(c.step)) ||
    (fields(c, 'type first last') && c.type === 'lookup' && number(c.first) && number(c.last))
  )
}

function dataset(value: unknown) {
  if (
    !fields(
      value,
      'index id role orientation axes plane width height channels frames regionReads operations sampleType noData noDataRange otherNoData validRange components spatialReference levels omitted',
    ) ||
    !count(value.index) ||
    !optional(value.id, short) ||
    !optional(value.role, (v) => oneOf(v, 'main label overview thumbnail')) ||
    !optional(value.orientation, count) ||
    !optional(value.regionReads, (v) => typeof v === 'boolean') ||
    !list(value.axes, 16, axis) ||
    !optional(value.plane, (v) => list(v, 2, short)) ||
    ![value.width, value.height, value.channels, value.frames].every((n) => optional(n, count)) ||
    !list(value.operations, 3, (x) => oneOf(x, 'preview point extract')) ||
    !optional(value.sampleType, (t) =>
      oneOf(t, 'int8 uint8 int16 uint16 int32 uint32 int64 uint64 float16 float32 float64'),
    ) ||
    !optional(value.noData, (x) => marker(x) || list(x, 16, marker)) ||
    !optional(value.noDataRange, range) ||
    !optional(value.otherNoData, (x) => list(x, 16, marker)) ||
    !optional(value.validRange, range)
  )
    return false
  return (
    optional(value.components, (v) =>
      list(
        v,
        16,
        (c) =>
          fields(c, 'kind unit conversion valueTable whiteIsZero quantity undetect') &&
          oneOf(c.kind, 'scalar intensity red green blue alpha vector other') &&
          optional(c.quantity, short) &&
          optional(c.undetect, number) &&
          optional(c.unit, short) &&
          optional(c.valueTable, (v) => v === 'not-applied') &&
          optional(c.whiteIsZero, (v) => v === true) &&
          optional(
            c.conversion,
            (v) =>
              fields(v, 'scale offset unit') &&
              number(v.scale) &&
              number(v.offset) &&
              optional(v.unit, short),
          ),
      ),
    ) &&
    optional(
      value.spatialReference,
      (r) =>
        fields(r, 'kind pixelRegistration code authority pixelToWorld projection') &&
        short(r.kind) &&
        short(r.pixelRegistration) &&
        optional(r.code, marker) &&
        optional(r.authority, short) &&
        optional(r.pixelToWorld, (w) => list(w, 6, number)) &&
        optional(
          r.projection,
          (p) =>
            fields(p, 'name parameters') &&
            short(p.name) &&
            typeof p.parameters === 'object' &&
            p.parameters !== null &&
            Object.entries(p.parameters).every(
              ([key, v]) => short(key) && (marker(v) || list(v, 2, number)),
            ),
        ),
    ) &&
    optional(value.levels, (v) =>
      list(
        v,
        16,
        (l) => fields(l, 'level lengths') && count(l.level) && list(l.lengths, 16, count),
      ),
    ) &&
    optional(
      value.omitted,
      (v) =>
        fields(v, 'axes components levels') &&
        count(v.axes) &&
        count(v.components) &&
        count(v.levels),
    )
  )
}

/** Only successful metadata can be reused. Never use cache contents to open files. */
export function checkedEntry(
  value: unknown,
  primary: string,
  sources: ReadonlyMap<string, CollectionSource>,
): value is InventoryEntry {
  if (
    !fields(
      value,
      'primary status code verified reader format message datasetCount nextDataset datasets members image',
    ) ||
    value.primary !== primary ||
    value.status !== 'open' ||
    value.code !== 'METADATA_OPEN' ||
    value.verified !== 'metadata' ||
    !fields(value.reader, 'id version') ||
    !short(value.reader.id) ||
    !short(value.reader.version) ||
    !optional(value.format, short) ||
    !optional(value.message, short) ||
    !count(value.datasetCount) ||
    !optional(value.nextDataset, count) ||
    !list(value.datasets, 8, dataset)
  )
    return false
  const image = value.image
  if (
    image !== undefined &&
    (!fields(
      image,
      'width height displayWidth displayHeight hasAlpha orientation bitDepth animation',
    ) ||
      ![image.width, image.height, image.displayWidth, image.displayHeight].every(count) ||
      typeof image.hasAlpha !== 'boolean' ||
      !optional(image.orientation, count) ||
      !optional(image.bitDepth, count) ||
      !optional(
        image.animation,
        (a) =>
          fields(a, 'ticksPerSecondNumerator ticksPerSecondDenominator loops haveTimecodes') &&
          count(a.ticksPerSecondNumerator) &&
          count(a.ticksPerSecondDenominator) &&
          count(a.loops) &&
          typeof a.haveTimecodes === 'boolean',
      ))
  )
    return false
  if (
    !Array.isArray(value.datasets) ||
    typeof value.datasetCount !== 'number' ||
    value.datasetCount < 1 ||
    value.datasets.length !== Math.min(8, value.datasetCount)
  )
    return false
  const base = primary.slice(0, primary.lastIndexOf('/') + 1)
  const names = new Set<string>()
  if (
    !list(value.members, sources.size, (m) => {
      if (
        !fields(m, 'path role byteLength sha256') ||
        typeof m.path !== 'string' ||
        (names.size === 0 ? m.path !== primary : !m.path.startsWith(base)) ||
        names.has(m.path) ||
        !oneOf(
          m.role,
          'primary header data index ibd world projection store-metadata store-member companion',
        )
      )
        return false
      const current = sources.get(m.path)
      names.add(m.path)
      return (
        current?.sha256 !== undefined &&
        m.sha256 === current.sha256 &&
        m.byteLength === current.source.size
      )
    })
  )
    return false
  return names.has(primary)
}
