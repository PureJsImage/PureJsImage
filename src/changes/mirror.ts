import type { PageLines } from './lines.ts'
import type { WordChange } from './types.ts'

/** Puts two texts in an order that does not depend on which one is the old one. */
export function inOrder(one: readonly PageLines[], two: readonly PageLines[]) {
  const texts = (pages: readonly PageLines[]) =>
    pages.flatMap(({ lines }) => lines.flatMap(({ words }) => words.map(({ text }) => text)))
  const [a, b] = [texts(one), texts(two)]
  if (a.length !== b.length) return a.length < b.length
  const at = a.findIndex((text, i) => text !== b[i])
  return at < 0 || (a[at] ?? '') < (b[at] ?? '')
}

/** The same change, seen from the other file. */
export const mirrored = ({
  kind,
  old,
  new: next,
  near,
  was,
  part,
  ...rest
}: WordChange): WordChange => ({
  kind: kind === 'new' ? 'gone' : kind === 'gone' ? 'new' : kind,
  ...(next ? { old: next } : {}),
  ...(old ? { new: old } : {}),
  ...(part ? { part: { old: part.new, new: part.old } } : {}),
  ...(kind === 'cell'
    ? { ...(was && { near: was }), ...(near && { was: near }) }
    : near && { near }),
  ...rest,
})
