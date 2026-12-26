import type { Failure } from './folders.ts'
import { type ChangeReport, type PictureChange, type Verdict, verdicts } from './types.ts'

/** Smaller new pictures hide small changes. Say so from here on. */
const small = 0.5

export function reportOf(
  pictures: readonly PictureChange[],
  failed: readonly Failure[],
  notes: readonly string[],
): ChangeReport {
  const counts: Partial<Record<Verdict | 'failed', number>> = {}
  for (const verdict of verdicts) {
    const count = pictures.filter((picture) => picture.verdict === verdict).length
    if (count) counts[verdict] = count
  }
  if (failed.length) counts.failed = failed.length
  const words = Object.entries(counts).map(([verdict, count]) =>
    verdict === 'failed' ? `${count} not read` : `${count} ${verdict}`,
  )
  const all = pictures.length + failed.length
  const tiny = pictures.filter(({ verdict, scale }) => verdict === 'same' && (scale ?? 1) < small)
  return {
    summary: `${all} ${all === 1 ? 'picture' : 'pictures'}: ${words.join(', ')}`,
    counts,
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
