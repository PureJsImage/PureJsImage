// Worker calls. Keep the index as an in-memory File so a new question can read slices.
import { findCopies, inspect, openImage, openView } from 'purejsimage/browser'
import type { Area, LocalFile } from '../app/protocol.ts'
import type { Address } from './work.ts'

export interface Search {
  files: readonly LocalFile[]
  index: File
  of?: File
  maxChecks?: number
}
export type Report = Awaited<ReturnType<typeof collect>>['report']
export type Entry = Report['files'][number]
export type Link = Report['links'][number]

async function collect(
  { files, index, of, maxChecks }: Search,
  signal: AbortSignal,
  progress: (text: string) => void,
) {
  const names = new Map(files.map((f) => [f.input, f.name]))
  const verb = { read: 'Reading', index: 'Indexing', search: 'Searching', verify: 'Checking' }
  let last = -100
  const {
    index: next,
    places,
    files: entries,
    groups,
    ...rest
  } = await findCopies(files, {
    index,
    signal,
    maxEntriesPerFile: 1024,
    ...(of ? { of } : {}),
    ...(maxChecks ? { maxChecks } : {}),
    onProgress({ phase, file, completed, total }) {
      const now = performance.now()
      if (now - last < 80 && completed !== total && completed > 1) return
      last = now
      progress(`${verb[phase]} ${completed} of ${total} · ${file}`)
    },
  })
  if (!(next instanceof File)) throw new Error('Choose a smaller folder and try again.')
  // The report holds the files themselves. The page and the downloads show their names.
  function named<T extends (typeof places)[number]['picture']>(picture: T) {
    const file = picture.file instanceof File && names.get(picture.file)
    if (!file) throw new Error('Choose the folder again. A matching file is missing.')
    return { ...picture, file }
  }
  const report = {
    ...rest,
    places: places.map((place) => ({ ...place, picture: named(place.picture) })),
    files: entries.map((entry) => ({ ...entry, picture: named(entry.picture) })),
    groups: groups.map((group) => ({ ...group, pictures: group.pictures.map(named) })),
  }
  return { next, report }
}
export async function search(
  request: Search,
  signal: AbortSignal,
  progress: (text: string) => void,
) {
  const { next, report } = await collect(request, signal, progress)
  progress('Preparing the list…')
  return {
    index: next,
    report,
    json: new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
    csv: csv(report),
  }
}

function csv(report: Report) {
  const rows: string[] = []
  const cell = (value: string | number | undefined) => {
    const text = String(value ?? '')
    // A spreadsheet must not run a formula from a file name.
    const safe = typeof value === 'string' && /^\s*[=+@-]/u.test(text) ? `'${text}` : text
    return `"${safe.replaceAll('"', '""')}"`
  }
  const row = (...values: (string | number | undefined)[]) => rows.push(values.map(cell).join(','))
  row(
    'file',
    'group',
    'width',
    'height',
    'bytes',
    'kind',
    'other',
    'x',
    'y',
    'box width',
    'box height',
    'note',
  )
  const groups = new Map<string, string>()
  for (const group of report.groups) for (const name of group.names) groups.set(name, group.name)
  for (const f of report.files)
    row(f.name, groups.get(f.name), f.width, f.height, f.byteLength, '', '', '', '', '', '', f.note)
  for (const link of report.links)
    row(
      link.from,
      groups.get(link.from),
      '',
      '',
      '',
      link.kind,
      link.to,
      '',
      '',
      '',
      '',
      link.reason,
    )
  for (const { picture, box, kind, reason } of report.places) {
    const { file, page, dataset, frame } = picture
    const name =
      page !== undefined
        ? `${file}#page=${page}`
        : dataset !== undefined
          ? `${file}#dataset=${dataset}`
          : frame !== undefined
            ? `${file}#frame=${frame}`
            : file
    row(name, '', '', '', '', kind, '', box.x, box.y, box.width, box.height, reason)
  }
  for (const { file, message } of report.failed)
    row(file, '', '', '', '', 'failed', '', '', '', '', '', message)
  for (const note of report.notes) row('', '', '', '', '', 'note', '', '', '', '', '', note)
  return new Blob([rows.join('\r\n')], { type: 'text/csv;charset=utf-8' })
}

export async function previewCopy(
  { address, area, pdf }: { address: Address; area?: Area; pdf?: boolean },
  signal: AbortSignal,
) {
  const view = await openView(address, {
    maxEdge: area ? Math.max(64, area.width, area.height) : 224,
    maxTokens: area ? 6000 : 80,
    signal,
  })
  try {
    const part = area ? await view.zoom(area) : view.overview
    if (area && part.scale > 1) throw new Error('Choose a smaller part to see it at full size.')
    const page =
      pdf && address.dataset !== undefined
        ? (await inspect(address.file)).datasets.find((d) => d.index === address.dataset)?.pdf?.page
        : undefined
    // A model can read a long picture in strips. A box needs a continuous preview.
    const image =
      part.position.length > 1
        ? await openImage(address)
            .resize({ width: 224, height: 224 })
            .file({ format: 'png', signal })
        : part
    const first = part.toFile(0, 0),
      last = part.toFile(part.width - 1, part.height - 1)
    const blob = new Blob([Uint8Array.from(image.bytes)], { type: image.mimeType })
    return { blob, page, flipY: first.y > last.y, flipX: first.x > last.x }
  } finally {
    await view.close()
  }
}
