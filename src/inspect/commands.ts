import { isHttpInput } from './flags.ts'
import type { Operation } from './operations.ts'
import { quoted } from './pdf-hint.ts'

interface CommandForm {
  readonly program?: string | undefined
  readonly inShell?: boolean
  /** The page that the user asked about. */
  readonly page?: number | undefined
}

export const fileArgument = (path: string) => (path.startsWith('-') ? `./${path}` : path)

/** `inShell` is a shell without programs, where the host reads scans and `text` takes one page. */
export function commands(
  entries: readonly Operation[],
  path: string,
  { program = 'npx purejsimage', inShell = false, page: asked }: CommandForm = {},
) {
  const file = isHttpInput(path) ? 'INPUT' : fileArgument(path)
  return entries.map((entry) => {
    const { name, about } = entry
    const run = (...args: string[]) => ({
      name,
      about,
      command: [program, ...args.map(quoted)].join(' '),
    })
    if ('reason' in entry) return entry
    if ('measure' in entry)
      return run('cite', file, '--example', '--measure', JSON.stringify(entry.measure))
    if ('request' in entry) {
      if (isHttpInput(path))
        return {
          name,
          about,
          reason: 'Download the file and its companions for a local measurement.',
        }
      return run(
        'run',
        '--reader',
        entry.reader,
        '--input',
        file,
        ...(entry.example ? ['--example'] : []),
        '--request',
        JSON.stringify(entry.request),
      )
    }
    if ('program' in entry) return run('run', JSON.stringify(entry.program), file)
    if (entry.name === 'text' || entry.name === 'tables') {
      const chosen = ['--page', String(entry.options.page)]
      if (entry.name === 'tables') return run('tables', file, ...(asked ? chosen : []))
      if (inShell) return run('text', file, ...chosen, '--json')
      const reader = entry.scan ? ['--words', 'tesseract'] : []
      return run('text', file, ...(asked ? chosen : []), ...reader)
    }
    if (entry.name === 'cite') {
      const {
        page,
        region: { x, y, width, height },
      } = entry.options
      return run('cite', file, '--page', String(page), '--region', [x, y, width, height].join(','))
    }
    const { reader, dataset, frame, at, channel, page } = entry.options
    const args: string[] = []
    if (reader) args.push('--reader', reader)
    if (page !== undefined) args.push('--page', String(page))
    if (dataset !== undefined) args.push('--dataset', String(dataset))
    if (frame !== undefined) args.push('--frame', String(frame))
    if (channel !== undefined) args.push('--channel', String(channel))
    for (const [id, index] of Object.entries(at ?? {})) args.push('--at', `${id}=${index}`)
    if (entry.name === 'point')
      return run('extract', file, ...args, '--point', `${entry.options.x},${entry.options.y}`)
    if (entry.name === 'extract') {
      const r = entry.options.region
      if (r) args.push('--region', [r.x, r.y, r.width, r.height].join(','))
      return run('extract', file, ...args, '--output', 'samples.npy')
    }
    if (entry.options.maxEdge) args.push('--max-edge', String(entry.options.maxEdge))
    return run('view', file, ...args)
  })
}
