import type { FormatPlatform } from '../inspect/formats.ts'
import { withInput } from '../inspect/inspect.ts'
import type { SelectionOptions } from '../inspect/selection.ts'
import type { Source } from '../sheet/read.ts'
import { comparePictures } from './judge.ts'
import { verdictOf } from './matcher.ts'
import type { Box } from './places.ts'
import { type Picture, pictureOf } from './read.ts'
import type { Found } from './types.ts'

/** What happened between two chosen pictures. The places count from the corner of each picture. */
export async function verdictFor(
  old: Source,
  next: Source,
  platform: FormatPlatform,
): Promise<Found & { readonly sizes: readonly [number, number][] }> {
  const discover = await platform.formats.discover()
  const opened = <T>({ input, options }: Source, use: (picture: Picture) => Promise<T>) =>
    withInput(input, options, async (s) => use(await pictureOf(s, platform, options)), discover)
  return opened(old, (before) =>
    opened(next, async (after) => {
      const judged = await comparePictures(before, after)
      const from = (options: SelectionOptions, [x, y, w, h]: Box): Box => {
        const { x: left = 0, y: top = 0 } = options.region ?? {}
        return [x + left, y + top, w, h]
      }
      return {
        verdict: verdictOf(judged),
        ...(judged.reason ? { reason: judged.reason } : {}),
        ...judged.remarks,
        ...(before.format !== after.format ? { formats: [before.format, after.format] } : {}),
        changes: judged.changes.map((change) => ({
          ...change,
          old: from(old.options, change.old),
          new: from(next.options, change.new),
        })),
        sizes: [before, after].map(({ width, height }) => [width, height]),
      }
    }),
  )
}
