import type { SavedLine } from './disk.ts'
import { commandName } from './name.ts'
import type { State } from './types.ts'

const escapes: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
/** Letters that change the order of the text around them would let a name hide its end. */
const hidden = /[\p{Cc}\u2028\u2029\p{Bidi_Control}]/gu
const html = (text: string | number) =>
  `${text}`.replace(hidden, ' ').replace(/[&<>"']/gu, (letter) => escapes[letter] ?? '')
/** A relative address. Each part is a name, and none can start a scheme. */
const address = (path: string) => html(`./${path.split('/').map(encodeURIComponent).join('/')}`)

const style = `
:root { color-scheme: light dark; --line: #8884; --soft: #8881; --bad: #c0392b; --ask: #b7791f; --good: #2f855a }
body { font: 15px/1.45 system-ui, sans-serif; margin: 0 auto; max-width: 1200px; padding: 1.5rem }
h1 { font-size: 1.5rem } h2 { font-size: 1.15rem; margin-top: 2.5rem }
table { border-collapse: collapse; width: 100% }
th, td { border-bottom: 1px solid var(--line); padding: .6rem .7rem; text-align: left; vertical-align: top }
th { font-weight: 600 }
.lines { table-layout: fixed }
.lines td { overflow-wrap: anywhere }
.lines th { width: 32% } .lines th:first-child { width: 18% } .lines th:nth-child(2) { width: 14% } .lines th:last-child { width: 36% }
.lines tr { content-visibility: auto; contain-intrinsic-size: auto 120px }
.counts { width: auto }
.counts td:nth-child(2), .counts th:nth-child(2) { text-align: right }
.number { font-size: 1.15rem; font-weight: 600 }
.state { border: 1px solid; border-radius: 4px; font-size: .85rem; padding: .05rem .4rem; white-space: nowrap }
.yes { color: var(--good) } .look, .unclear { color: var(--ask) } .no, .failed, .over { color: var(--bad) }
img { background: #fff; display: block; height: auto; max-width: min(560px, 100%) }
.small { font-size: .85rem; opacity: .8 }
ul { margin: .3rem 0 0; padding-left: 1.1rem }
`

export const states: readonly State[] = ['yes', 'look', 'unclear', 'no', 'failed']
export type Counts = Readonly<Record<State, number>>
const meaning: Readonly<Record<State, string>> = {
  yes: 'Found, and nothing about it is in doubt',
  look: 'Found, with a note. Look at the picture',
  unclear: 'Several places fit, or something is crossed out or drawn there',
  no: 'The file does not say it',
  failed: 'The file or the question could not be read',
}

/** Whether a person has to look at a line before it can be used. */
export const needsPerson = ({ state }: { readonly state: State }) =>
  state === 'look' || state === 'unclear' || state === 'failed'

export interface Facts {
  readonly files: number
  readonly counts: Counts
  readonly outside: number
  readonly madeBy: string
}

const head = (columns: readonly string[]) =>
  `<thead><tr>${columns.map((name) => `<th scope="col">${name}</th>`).join('')}</tr></thead>`
export const linesHead = `<table class="lines">${head(['File', 'Value', 'Number or words', 'Where'])}<tbody>\n`
export const linesEnd = '</tbody></table>\n'

/** The start of the page. `digest` gives the SHA-256 of a text in base64. */
export function reportStart(
  { files, counts, outside, madeBy }: Facts,
  digest: (text: string) => string,
) {
  const open = states
    .filter((state) => needsPerson({ state }))
    .reduce((sum, one) => sum + counts[one], 0)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'sha256-${digest(style)}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${files} files, ${open} lines to look at</title>
<style>${style}</style>
</head>
<body>
<h1>${files === 1 ? '1 file' : `${files} files`}</h1>
<table class="counts">${head(['State', 'Lines', 'Meaning'])}<tbody>
${states.map((state) => `<tr><td><span class="state ${state}">${state}</span></td><td>${counts[state]}</td><td>${meaning[state]}</td></tr>`).join('\n')}
</tbody></table>
<p>${outside ? `<strong class="over">${outside === 1 ? '1 value is' : `${outside} values are`} outside the limit.</strong> ` : ''}Each picture shows the place in the file. Its citation opens it again: <code>npx purejsimage cite CITATION.json FILE</code>. To check all of them, use <code>npx purejsimage ${commandName} FOLDER --check</code>.</p>
<p class="small">Made by ${html(madeBy)}. All lines are in <a href="./table.csv">table.csv</a>.</p>
`
}

const numberOf = ({ value, unit }: SavedLine) =>
  value === undefined
    ? ''
    : `<div class="number">${html(value)}${unit === undefined || unit === '1' ? '' : ` ${html(unit)}`}</div>`

function limitsOf({ min, max, within }: SavedLine) {
  const bounds = [
    ...(min === undefined ? [] : [`at least ${html(min)}`]),
    ...(max === undefined ? [] : [`at most ${html(max)}`]),
  ].join(', ')
  if (!bounds) return ''
  const answer =
    within === 'no'
      ? '<strong class="over">outside the limit</strong>'
      : within === 'yes'
        ? 'within the limit'
        : 'not compared'
  return `<div>${bounds}: ${answer}</div>`
}

/** One line of the table with its picture. */
export function reportLine(line: SavedLine) {
  const { file, name, item, state, text, fileUnit, page, row, heading, notes, saved } = line
  const where = [
    ...(saved?.spectra ? [`<a href="${address(saved.spectra)}">Spectra (CSV)</a>`] : []),
    ...(page === undefined ? [] : [`page ${page}`]),
    ...(row === undefined ? [] : [`row \u201c${html(row)}\u201d`]),
    ...(heading === undefined ? [] : [`heading \u201c${html(heading)}\u201d`]),
  ].join(', ')
  const read = [`${line.value}`, `${line.value} ${line.unit}`]
  const said = text === undefined || read.includes(text.replace(/\.$/u, '')) ? undefined : text
  const size =
    saved?.width && saved.height ? ` width="${saved.width}" height="${saved.height}"` : ''
  return `<tr><td>${html(file)}</td><td>${name === undefined ? '' : `<div>${html(name)}</div>`}${item === undefined ? '' : `<div>${html(item)}</div>`}<span class="state ${state}">${state}</span></td><td>${numberOf(line)}${limitsOf(line)}${said === undefined ? '' : `<div class="small">In the file: \u201c${html(said)}\u201d</div>`}${fileUnit === undefined || fileUnit === line.unit ? '' : `<div class="small">Unit in the file: ${html(fileUnit)}</div>`}${notes.length ? `<ul>${notes.map((note) => `<li>${html(note)}</li>`).join('')}</ul>` : ''}</td><td>${where}${saved?.picture ? `<a href="${address(saved.picture)}"><img loading="lazy" decoding="async" alt="The place in the file" src="${address(saved.picture)}"${size}></a>` : ''}${saved?.citation ? `<a class="small" href="${address(saved.citation)}">Citation</a>` : ''}</td></tr>\n`
}

export const section = (title: string) => `<h2>${title}</h2>\n`
export const reportEnd = '</body>\n</html>\n'
