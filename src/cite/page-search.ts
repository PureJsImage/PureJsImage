import { termsOf, wantedTerms } from './find.ts'
import { plain } from './match.ts'
import type { NamedPage } from './named-page.ts'
import type { PageText, Paper } from './paper.ts'
import type { CitedPicture } from './types.ts'

/** Keep the index only as long as the paper keeps the words. A new grid gets new words. */
const indexes = new WeakMap<PageText, ReturnType<typeof indexOf>>()

function indexOf({ words }: PageText) {
  const all = words.map(({ text }) => text).join(' ')
  const terms = [...new Set(termsOf(all))]
  const letters = plain(all).replace(/\s/gu, '')
  // "max." can stand for "maximum", and a file can store a word in parts.
  const isLike = (term: string) =>
    letters.includes(term) ||
    (!/\d/u.test(term) &&
      terms.some((word) =>
        term.length < word.length ? word[0] === term[0] : word.length > 2 && term.startsWith(word),
      ))
  const fit = (names: readonly string[]) => {
    const short = names.map((name) => name.replace(/[([][^()[\]]*[)\]]/gu, ' '))
    const wanted = short.flatMap(wantedTerms)
    if (!wanted.every(isLike)) return 0
    if (!wanted.every((term) => terms.includes(term))) return 1
    return short.every((name) => letters.includes(plain(name).replace(/\s/gu, ''))) ? 3 : 2
  }
  return { fit, terms, length: letters.length }
}

export function indexFor(text: PageText) {
  const known = indexes.get(text)
  if (known) return known
  const made = indexOf(text)
  // Bound the index by the word budget, even for one very long string.
  if (made.length <= 32 * text.words.length && made.terms.length <= 2 * text.words.length)
    indexes.set(text, made)
  return made
}

/** Only the last page keeps its lines, gray pixels and tables between questions. */
export const lastPage = new WeakMap<Paper, { text: PageText; page: NamedPage }>()

/** A later question about a region can use the lines found by an earlier search. */
export const namesOnly = new WeakMap<
  Paper,
  {
    last?: { key: string; picture: CitedPicture; more: readonly string[] }
  }
>()
