// The colors of a picture that shows values, with black and white under control.
import { button, h, option } from './dom.ts'
import { short, unitFor, words } from './numbers.ts'
import type { Picture, Show } from './protocol.ts'

const palettes = ['grayscale', 'viridis', 'magma', 'plasma', 'inferno'] as const

/** `change` gets the new way to show the values. Nothing is drawn for colors, masks and objects. */
export function renderLegend(
  holder: HTMLElement,
  picture: Picture | undefined,
  show: Show,
  unitName: string | undefined,
  change: (show: Show) => void,
) {
  const range = show.range ?? picture?.range
  holder.hidden = picture?.kind !== 'values' || !range
  if (!range || holder.hidden) return
  const unit = unitFor(unitName, Math.max(...range.map(Math.abs)))
  const { palette = 'grayscale', range: fixed } = show
  const select = h('select', { id: 'palette', 'aria-label': 'Colors for the values' })
  for (const name of palettes) select.add(option(name, words(name), name === palette))
  select.addEventListener('change', () => {
    const next = palettes.find((name) => name === select.value)
    const { palette: _old, ...rest } = show
    change(next && next !== 'grayscale' ? { ...rest, palette: next } : rest)
  })
  const ends = range.map((value, i) => {
    const box = h('input', {
      id: i ? 'white' : 'black',
      type: 'number',
      step: 'any',
      value: Number((value * unit.factor).toPrecision(5)),
      'aria-label': i ? 'Brightest value' : 'Darkest value',
      title: `${short(value * unit.factor)} ${unit.name}`,
    })
    box.addEventListener('change', () => {
      const [black, white] = ends.map((end) => end.valueAsNumber / unit.factor)
      const wrong = black === undefined || white === undefined || !(black < white)
      box.setCustomValidity(wrong ? 'The dark end must be below the bright end.' : '')
      if (box.reportValidity() && !wrong) change({ ...show, range: [black, white] })
    })
    return box
  })
  const [black, white] = ends
  holder.replaceChildren(
    select,
    black ?? '',
    h('span', { class: `ramp ${palette}`, 'aria-hidden': 'true' }),
    white ?? '',
    unit.name ? h('span', {}, unit.name) : '',
    fixed
      ? button('Find the range again', () => {
          const { range: _range, ...rest } = show
          change(rest)
        })
      : button('Fix this range', () => change({ ...show, range }), {
          title: 'The range was found in the image. A fixed one stays the same for other images.',
        }),
  )
}
