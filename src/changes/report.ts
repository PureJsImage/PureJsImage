import { type FolderChanges, type PictureChange, type Verdict, verdicts } from './types.ts'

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
    kind: 'folders',
    ...counted(pictures, failed.length),
    pictures,
    failed,
    notes: [
      ...notes,
      ...(tiny.length
        ? [
            `${tiny.length} new pictures are less than half as wide as the old ones. A changed letter may not show in them.`,
          ]
        : []),
    ],
  }
}
