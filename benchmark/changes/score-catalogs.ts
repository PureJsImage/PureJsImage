import type { DocumentChanges, FigureChange, WordChange } from '../../src/changes/types.ts'
import type { TrueCatalog, TrueItem } from './truth.ts'

const plain = (text: string | undefined) => (text ?? '').replace(/\s/gu, '')
const quiet = new Set(['same', 'moved'])

/** The lines of a product that differ, as pairs. A product never gets or loses a line. */
const changed = ({ lines }: TrueItem) =>
  (lines.old ?? []).flatMap((old, i) => {
    const next = lines.new?.[i]
    return next === undefined || next === old ? [] : [{ old, new: next }]
  })

/**
 * Counts what the answer says about each product. `count` gets short names: RIGHT, `unclear`, and
 * the words MISSED and FALSE for the mistakes.
 */
export function judgeCatalog(
  truth: TrueCatalog,
  report: DocumentChanges,
  count: (name: string, by?: number) => void,
  show: (...words: unknown[]) => void,
) {
  const used = new Set<WordChange | FigureChange>()
  const take = (test: (change: WordChange) => boolean) => {
    const found = report.words.find((change) => !used.has(change) && test(change))
    if (found) used.add(found)
    return found
  }
  const has = (text: string | undefined, line: string) => plain(text).includes(plain(line))
  for (const item of truth.items) {
    const { code, lines, pages } = item
    const kind = code === undefined ? 'no code, ' : ''
    if (!lines.old || !lines.new) {
      const side = lines.old ? 'old' : 'new'
      const all = lines[side] ?? []
      const whole = take(
        (change) => change[side] !== undefined && plain(change[side].text) === plain(all.join('')),
      )
      // Several entries for one product tell the same, but a person has to read more.
      const parts = whole
        ? []
        : all.map((line) =>
            take(({ old, new: next }) =>
              side === 'old' ? !next && has(old?.text, line) : !old && has(next?.text, line),
            ),
          )
      const told = whole ? 'RIGHT' : parts.every((part) => part) ? 'in parts' : 'MISSED'
      count(`${kind}product ${side === 'old' ? 'gone' : 'new'} ${told}`)
      if (told !== 'RIGHT') show(told, item)
      continue
    }
    for (const line of changed(item)) {
      const pair = take(
        ({ old, new: next }) =>
          plain(old?.text) === plain(line.old) && plain(next?.text) === plain(line.new),
      )
      if (pair) {
        const named = code === undefined || pair.near === code
        count(`${kind}line ${named ? 'RIGHT' : 'without its code'}`)
        if (!named) show('no code', line, code, pair)
        continue
      }
      const loose = take(
        ({ old, new: next }) => has(old?.text, line.old) && has(next?.text, line.new),
      )
      const part =
        loose ?? take(({ old, new: next, near }) => !!old && !!next && !!code && near === code)
      if (part) {
        count(`${kind}line as a part or with others`)
        show('part', line, part)
        continue
      }
      // Without a code, a product with another photo and price can only be told as gone and new.
      const whole = code === undefined
      const is = (text: string | undefined, line: string) =>
        whole ? has(text, line) : plain(text) === plain(line)
      const gone = take(({ old, new: next }) => !next && is(old?.text, line.old))
      const fresh = take(({ old, new: next }) => !old && is(next?.text, line.new))
      count(`${kind}line ${gone && fresh ? 'as gone and new' : 'MISSED'}`)
      show(gone && fresh ? 'gone and new' : 'MISSED', line, code, pages)
    }
  }
  for (const change of report.words)
    if (!used.has(change)) {
      count(`words FALSE ${change.kind}`)
      show('FALSE', change)
    }
  // The pictures, by the code and else by the place.
  for (const item of truth.items) {
    const { code, photo, pages, was } = item
    const kind = code === undefined ? 'no code, ' : ''
    const answers = report.figures.filter(
      (f) => !used.has(f) && code !== undefined && f.name === code,
    )
    const [answer] = answers
    if (answer) used.add(answer)
    else if (code !== undefined) {
      count(`photo ${photo} NO ENTRY`)
      show('no entry', item)
      continue
    } else continue
    const got = answer.verdict
    const want = !pages.old ? 'new' : !pages.new ? 'gone' : photo
    const right = want === 'same' ? quiet.has(got) : want === got
    const outcome = right
      ? 'RIGHT'
      : got === 'unclear'
        ? 'unclear'
        : quiet.has(got)
          ? 'MISSED'
          : want === 'same'
            ? `FALSE ${got}`
            : `as ${got}`
    count(`${kind}photo ${want} ${outcome}`)
    if (!right) show(outcome, item, answer)
    if (right && was?.length && !was.includes(answer.was?.name ?? '')) {
      count('photo other without its source')
      show('source', was, answer)
    }
  }
  const left = report.figures.filter((f) => !used.has(f))
  const free = truth.items.filter(({ code }) => code === undefined)
  // Products without a code are found by their pages.
  for (const item of free) {
    const want = !item.pages.old ? 'new' : !item.pages.new ? 'gone' : item.photo
    const here = (f: FigureChange) =>
      !used.has(f) &&
      (item.pages.old === undefined || !f.old || f.old.page === item.pages.old) &&
      (item.pages.new === undefined || !f.new || f.new.page === item.pages.new)
    const fits = (f: FigureChange) =>
      here(f) && (want === 'same' ? quiet.has(f.verdict) : f.verdict === want)
    const one = left.find(fits)
    if (one) {
      used.add(one)
      count(`no code, photo ${want} RIGHT`)
      continue
    }
    const parts = [
      left.find((f) => here(f) && f.old && !f.new),
      left.find((f) => here(f) && !f.old),
    ]
    const doubt = left.find((f) => here(f) && f.verdict === 'unclear')
    for (const f of doubt ? [doubt] : parts) if (f) used.add(f)
    const told = doubt ? 'unclear' : parts.every((f) => f) ? 'as gone and new' : 'MISSED'
    count(`no code, photo ${want} ${told}`)
    show(told, want, item)
  }
  for (const f of report.figures) {
    if (used.has(f)) continue
    count(`photo FALSE ${f.verdict}`)
    show('extra', f)
  }
}
