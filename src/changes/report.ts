import type { FormatPlatform } from '../inspect/formats.ts'
import type { Scene } from './shots.ts'
import {
  type ChangeOptions,
  type ChangeReport,
  type FolderChanges,
  type PictureChange,
  type Verdict,
  verdicts,
} from './types.ts'

export interface Failure {
  readonly file: string
  readonly message: string
}

/** Smaller new pictures hide small changes. Say so from here on. */
const small = 0.5

/** Counts of the verdicts, and the same in words. */
export function counted(
  pictures: readonly { readonly verdict: Verdict }[],
  failed: number,
  name = 'picture',
) {
  const counts: Partial<Record<Verdict | 'failed', number>> = {}
  for (const verdict of verdicts) {
    const count = pictures.filter((picture) => picture.verdict === verdict).length
    if (count) counts[verdict] = count
  }
  if (failed) counts.failed = failed
  const words = Object.entries(counts).map(([verdict, count]) =>
    verdict === 'failed' ? `${count} not read` : `${count} ${verdict}`,
  )
  const all = pictures.length + failed
  return { counts, summary: `${all} ${name}${all === 1 ? '' : 's'}: ${words.join(', ')}` }
}

export function reportOf(
  pictures: readonly PictureChange[],
  failed: readonly Failure[],
  notes: readonly string[],
): FolderChanges {
  const tiny = pictures.filter(({ verdict, scale }) => verdict === 'same' && (scale ?? 1) < small)
  return {
    kind: 'pictures',
    ...counted(pictures, failed.length),
    pictures,
    failed,
    notes: [
      ...notes,
      ...(tiny.length
        ? [
            `${tiny.length === 1 ? '1 new picture is' : `${tiny.length} new pictures are`} less than half as wide as before. A changed letter may not show there.`,
          ]
        : []),
    ],
  }
}

/** Adds the pictures that the options ask for. */
export async function withPictures<T extends ChangeReport>(
  report: T,
  scenes: () => readonly Scene[],
  platform: FormatPlatform,
  options: ChangeOptions,
): Promise<T> {
  if (!options.pictures && !options.sheet) return report
  const { drawPairs, saveParts } = await import('./shots.ts')
  const all = scenes()
  const saved = options.pictures ? await saveParts(all, platform, options) : undefined
  const drawn = options.sheet ? await drawPairs(all, platform, options) : undefined
  return {
    ...report,
    notes: [...report.notes, ...(saved?.notes ?? []), ...(drawn?.notes ?? [])],
    ...(saved ? { parts: saved.parts } : {}),
    ...(drawn?.sheet ? { sheet: drawn.sheet } : {}),
  }
}
