import type { Client } from '../app/client.ts'
import { button, h } from '../app/dom.ts'
import type { LocalFile } from '../app/protocol.ts'
import { element } from './controls.ts'
import type { Job } from './copies.ts'
import { explainError } from './errors.ts'
import { compare } from './pair.ts'
import { previews, zoom } from './previews.ts'
import type { Entry, Link, Report } from './search.ts'
import type { Address } from './work.ts'

function title({ picture: p, page, format }: Entry) {
  if (p.page !== undefined) return `Page ${p.page}`
  if (p.frame !== undefined) return `TIFF page ${p.frame + 1} · frame ${p.frame}`
  if (p.dataset === undefined) return format.toUpperCase()
  if (/pdf/i.test(format)) return `Figure ${p.dataset}${page ? ` · page ${page}` : ''}`
  if (/psd|psb/i.test(format)) return p.dataset ? `Layer ${p.dataset}` : 'Composite'
  if (/tiff/i.test(format)) return `TIFF page ${p.dataset + 1}`
  return `Dataset ${p.dataset}`
}
function reason(link: Pick<Report['places'][number], 'kind' | 'reason'>) {
  const words = {
    identical: 'Same bytes',
    'equal-pixels': 'Same pixels',
    resized: 'Resized',
    reencoded: 'Saved again',
    turned: 'Turned',
    mirrored: 'Mirrored',
    inside: 'Cropped',
    contains: 'A part of your picture',
    shared: 'Only part of the picture matches',
    variant: 'Details line up but pixels differ',
    edited: 'Edited',
    'separate-shot': 'Likely separate shots',
  }
  return words[link.kind] + (link.reason ? ` · ${link.reason}` : '')
}
function notes(report: Report, more: (() => void) | undefined) {
  const list = element('places')
  const { unchecked } = report
  // The button takes the place of the note that names the option.
  const left = more && unchecked ? more : undefined
  for (const note of report.notes)
    if (!left || !note.includes('maxChecks')) list.append(h('p', {}, note))
  if (left)
    list.append(
      h(
        'p',
        {},
        `${unchecked.toLocaleString('en-US')} possible ${unchecked === 1 ? 'place was' : 'places were'} not checked. `,
        button('Check more', left),
      ),
    )
  for (const f of report.files) if (f.note) list.append(h('p', {}, `${f.name} · ${f.note}`))
  if (report.failed.length) list.append(h('h2', {}, `Could not read ${report.failed.length}`))
  for (const { file, name = file, message } of report.failed)
    list.append(
      h('p', {}, explainError(message, name).message),
      h('details', {}, h('summary', {}, `${name} · Error details`), message),
    )
}
const pixels = (entry: Entry) => entry.width * entry.height

export function results(
  report: Report,
  files: readonly LocalFile[],
  client: Client,
  job: Job,
  more: (() => void) | undefined,
  of?: File,
) {
  const preview = previews(client)
  const source = new Map(files.map((f) => [f.name, f.input]))
  const facts = new Map(report.files.map((f) => [f.name, f]))
  const list = element('places')
  notes(report, more)
  function card(entry: Entry, text: string, place?: Report['places'][number]) {
    const { picture, width, height, byteLength } = entry
    const file = source.get(picture.file)
    if (!file) throw new Error('Choose the files again.')
    const address: Address = { ...picture, file }
    const item = h(
      'article',
      {},
      preview.thumbnail(entry, address, place?.box),
      h('strong', {}, picture.file),
      h('span', {}, title(entry)),
      h('span', {}, `${width} × ${height} · ${byteLength.toLocaleString('en-US')} bytes`),
      h('p', {}, text),
    )
    if (place && of) {
      const { x, y, width: w, height: t } = place.box
      const target = `${picture.file} · ${title(entry)}`
      item.append(
        h('span', {}, `X ${x}, Y ${y} · ${w} × ${t}`),
        h(
          'div',
          { class: 'line' },
          button('Zoom', () => zoom(job, address, place.box), { 'aria-label': `Zoom ${target}` }),
          button(
            'Compare',
            () => {
              const query = of.name === file.name ? new File([of], `query-${of.name}`) : of
              if (!compare({ file: query }, address))
                element('message').textContent = 'Allow a new tab to open What changed.'
            },
            { 'aria-label': `Compare ${target}` },
          ),
        ),
      )
    }
    return item
  }
  function* rows() {
    if (of) {
      if (!report.places.length)
        list.append(h('p', {}, 'No match confirmed. Try a larger crop with more detail.'))
      const row = h('div', { class: 'matches' })
      list.append(row)
      const byAddress = new Map(report.files.map((f) => [JSON.stringify(f.picture), f]))
      for (const p of report.places) {
        const entry = byAddress.get(JSON.stringify(p.picture))
        if (!entry) throw new Error('Choose the folder again. A match is missing.')
        row.append(card(entry, reason(p), p))
        yield
      }
      return
    }
    if (!report.groups.length)
      list.append(
        h('p', {}, 'No group of copies was confirmed. Check the notes and any shared parts below.'),
      )
    for (const [i, group] of report.groups.entries()) {
      const items = group.names
        .flatMap((name) => facts.get(name) ?? [])
        .sort((a, b) => pixels(b) - pixels(a))
      const first = items[0]
      if (!first) continue
      const links = new Map<string, Link>()
      for (const l of group.links) {
        for (const name of [l.from, l.to])
          if (!links.has(name) || l.from === first.name || l.to === first.name) links.set(name, l)
      }
      const row = h('div', { class: 'matches' })
      list.append(h('h2', {}, `Group ${i + 1} · ${items.length} pictures`), row)
      for (const f of items) {
        const link = links.get(f.name)
        const other = link?.from === f.name ? link.to : link?.from
        const match = other ? facts.get(other) : undefined
        const why =
          link && match && f !== first
            ? `${link.kind === 'resized' && pixels(f) < pixels(match) ? 'Smaller' : reason(link)} · ${match.picture.file}${match.picture.file === match.name ? '' : ` · ${title(match)}`}`
            : ''
        row.append(
          card(
            f,
            [pixels(f) === pixels(first) ? 'Most pixels' : '', why].filter(Boolean).join(' · '),
          ),
        )
        yield
      }
    }
    let heading = false
    for (const link of report.links) {
      if (!['separate-shot', 'variant', 'shared'].includes(link.kind)) continue
      const a = facts.get(link.from),
        b = facts.get(link.to)
      if (!a || !b) continue
      if (!heading) list.append(h('h2', {}, 'Separate shots and shared parts'))
      heading = true
      list.append(
        h('p', {}, reason(link)),
        h('div', { class: 'matches' }, card(a, ''), card(b, '')),
      )
      yield
    }
  }
  // Keep a keyboard path to each batch, including when one group has thousands of copies.
  const it = rows()
  const next = button('Show more pictures', () => advance())
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) advance()
    },
    { rootMargin: '350px' },
  )
  function advance() {
    observer.disconnect()
    next.remove()
    for (let i = 0; i < 16; i++) if (it.next().done) return
    list.append(next)
    observer.observe(next)
  }
  advance()
  return () => {
    observer.disconnect()
    preview.close()
  }
}
