// Says in plain words what a drawing left out and why a file does not open.
interface Note {
  readonly kind: string
  readonly count: number
}

const times = (count: number, one: string) =>
  `${count.toLocaleString('en-US')} ${one}${count === 1 ? '' : 's'}`

export function plainNote({ kind, count }: Note) {
  const font = /^Font (.+) replaced$/u.exec(kind)?.[1]
  if (font)
    return `The font ${font} is missing or damaged in this file. ${times(count, 'letter')} use plain built-in letters. The words keep their places.`
  const unsure = /^Check the character mapping of font (.+)$/u.exec(kind)?.[1]
  if (unsure)
    return `The font ${unsure} does not say clearly which letters it holds. Check ${times(count, 'letter')} against the original.`
  return `${kind.replace(/\.?$/u, '.')}${count > 1 ? ` This happened ${times(count, 'time')}.` : ''}`
}

/** `page` is the page that was asked for, or nothing while the file opens. */
export function explainPdf(text: string, name: string, page?: number) {
  const what = page === undefined ? name : `Page ${page}`
  if (/^Choose /u.test(text)) return text
  if (/password/iu.test(text))
    return `${name} needs a password. Open it in your PDF program, save a copy without a password and choose that copy.`
  if (/encryption/iu.test(text))
    return `${name} is protected in a way that this page cannot read. Save an unprotected copy with your PDF program.`
  if (/worker stopped|memory/iu.test(text))
    return `${what} needs more memory than this browser gives. Choose a smaller width or a smaller file.`
  if (/limit|smaller/iu.test(text))
    return page === undefined
      ? `${name} is too large for this page. Split it into smaller files.`
      : `Page ${page} is too large or too complex to draw at this size. Choose a smaller width or another page.`
  return page === undefined
    ? `${name} is damaged and cannot be opened. Download it again, or save a new copy with a PDF program.`
    : `Page ${page} is damaged and cannot be drawn. Try another page, or save a new copy with a PDF program.`
}
