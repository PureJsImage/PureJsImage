import type { Command, Pixel, Settings } from './model.ts'

function object(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value))
    return Object.fromEntries(Object.entries(value))
  throw new Error('Invalid request.')
}
function index(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  throw new Error('Use a nonnegative integer.')
}

function name(value: unknown) {
  if (typeof value === 'string' && value.length && value.length <= 1024) return value
  throw new Error('Select a file with a short relative name.')
}

function settings(input: unknown): Settings {
  const { format, edge, at, frame, level, points, palette } = object(input)
  if (format !== 'png' && format !== 'jpeg') throw new Error('Choose a preview format.')
  if (
    palette !== undefined &&
    palette !== 'viridis' &&
    palette !== 'magma' &&
    palette !== 'inferno' &&
    palette !== 'grayscale'
  )
    throw new Error('Choose a display palette.')
  const entries = Object.entries(object(at))
  if (!Array.isArray(points) || points.length > 2 || entries.length > 16)
    throw new Error('Invalid selection.')
  return {
    edge: index(edge),
    format,
    at: Object.fromEntries(
      entries.map(([axis, n]) => {
        if (!/^[a-z][a-z0-9-]{0,63}$/iu.test(axis)) throw new Error('Choose an axis.')
        return [axis, index(n)]
      }),
    ),
    points: points.map((p: unknown): Pixel => {
      const { x, y } = object(p)
      return { x: index(x), y: index(y) }
    }),
    ...(palette ? { palette } : {}),
    ...(frame === undefined ? {} : { frame: index(frame) }),
    ...(level === undefined ? {} : { level: index(level) }),
  }
}

export function request(input: unknown): { id: number; command: Command } {
  const data = object(input)
  const { action, files, sample, dataset } = data
  const id = index(data.id)
  switch (action) {
    case 'example':
      if (
        sample === 'header' ||
        sample === 'apple' ||
        sample === 'photo' ||
        sample === 'hela' ||
        sample === 'leica' ||
        sample === 'collection'
      )
        return { id, command: { action, sample } }
      break
    case 'files':
      if (!Array.isArray(files) || files.length === 0 || files.length > 8192) break
      return {
        id,
        command: {
          action,
          files: files.map((f: unknown) => {
            const file = object(f)
            if (!(file.input instanceof File)) throw new Error('Choose a file.')
            return { input: file.input, name: name(file.name) }
          }),
        },
      }
    case 'show':
      return {
        id,
        command: {
          action,
          primary: name(data.primary),
          ...(dataset === undefined ? {} : { dataset: index(dataset) }),
        },
      }
    case 'browse':
      return { id, command: { action, page: index(data.page) } }
    case 'change':
      return { id, command: { action, settings: settings(data.settings) } }
  }
  throw new Error('Choose up to 8,192 local files.')
}
