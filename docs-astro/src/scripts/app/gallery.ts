// Several files at once: what is among them, twelve on a page.
import type { Inventory, InventoryEntry } from 'purejsimage/inspect'
import type { Client } from './client.ts'
import { button, h } from './dom.ts'
import { plural, size } from './numbers.ts'
import type { Place } from './protocol.ts'
import { drawSmall } from './steps.ts'

export const pageSize = 12

const states: Readonly<Record<InventoryEntry['status'], string>> = {
  open: 'Ready',
  partial: 'Choose a dataset',
  ambiguous: 'More than one reader fits',
  'missing-companion': 'A file is missing',
  unsupported: 'No reader opens it',
  recognized: 'Known format',
  malformed: 'Damaged or incomplete',
  unreadable: 'Could not be read',
  'limit-exceeded': 'Over a limit',
}

export interface GalleryState {
  readonly inventory: Inventory
  readonly place: Place
  readonly page: number
  /** A .zarr folder came without the files that describe it. */
  readonly hiddenFiles: boolean
}

export function renderGallery(
  holder: HTMLElement,
  { inventory, place, page, hiddenFiles }: GalleryState,
  client: Client,
  signal: AbortSignal,
  events: { open(primary: string): void; turn(page: number): void },
) {
  const { summary, entries, skipped } = inventory
  const pages = Math.max(1, Math.ceil(entries.length / pageSize))
  const link = URL.createObjectURL(
    new Blob([`${JSON.stringify(inventory, null, 2)}\n`], { type: 'application/json' }),
  )
  signal.addEventListener('abort', () => URL.revokeObjectURL(link))
  const cards = entries.slice(page * pageSize, (page + 1) * pageSize).map((entry) => {
    const { primary, status, datasets, members, format, message, differences } = entry
    const picture = h('canvas', { width: 232, height: 150, 'aria-hidden': 'true' })
    const [first] = datasets
    const facts = [
      format,
      first?.width && first.height ? size(first.width, first.height) : '',
      members.length > 1 ? `${members.length} files` : '',
    ]
    const note = h(
      'small',
      {},
      status === 'open' ? (differences?.join(', ') ?? '') : (message ?? ''),
    )
    const card = button(
      h(
        'span',
        {},
        picture,
        h('strong', { dir: 'auto' }, primary),
        h('span', {}, facts.filter(Boolean).join(' · ') || states[status]),
        note,
      ),
      () => events.open(primary),
    )
    return { card, picture, note, entry }
  })
  holder.replaceChildren(
    h(
      'div',
      { class: 'gallery-head' },
      h(
        'p',
        {},
        h('strong', {}, `${plural(summary.files, 'file')}, ${plural(summary.groups, 'image')}`),
        ` · ${summary.open} ready · ${summary.attention} ${summary.attention === 1 ? 'needs' : 'need'} attention`,
      ),
      h(
        'a',
        { class: 'button', href: link, download: 'inventory.json', id: 'inventory' },
        'Download the list',
      ),
    ),
    ...(hiddenFiles
      ? [
          h(
            'p',
            { class: 'notice', role: 'status', id: 'zarr-warning' },
            'A .zarr folder came without .zgroup, .zarray or zarr.json. Some folder pickers leave out hidden files. Use purejsimage scan on the command line to include them.',
          ),
        ]
      : []),
    ...(skipped.length
      ? [
          h(
            'p',
            { class: 'hint' },
            `${skipped.length} skipped: ${skipped
              .slice(0, 12)
              .map(({ path, reason }) => `${path} (${reason})`)
              .join(', ')}`,
          ),
        ]
      : []),
    h('div', { class: 'cards' }, ...cards.map(({ card }) => card)),
    ...(pages > 1
      ? [
          h(
            'div',
            { class: 'row' },
            button('Previous', () => events.turn(page - 1), { disabled: page === 0 }),
            h('span', {}, `Page ${page + 1} of ${pages}`),
            button('Next', () => events.turn(page + 1), { disabled: page + 1 >= pages }),
          ),
        ]
      : []),
  )
  void (async () => {
    for (const { picture, note, entry } of cards) {
      if (signal.aborted) return
      if (entry.status !== 'open' && entry.status !== 'partial') continue
      try {
        const primary = entry.primary
        const { bitmap, text } = await client.call('thumbnail', { ...place, primary }, { signal })
        if (bitmap) drawSmall(picture, bitmap)
        if (text) note.textContent = [text, note.textContent].filter(Boolean).join(' · ')
      } catch (error) {
        if (signal.aborted) return
        note.textContent = error instanceof Error ? error.message : 'No preview'
      }
    }
  })()
}
