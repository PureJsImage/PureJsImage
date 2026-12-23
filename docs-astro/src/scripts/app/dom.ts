type Child = Node | string | false | null | undefined
type Attribute = string | number | boolean | undefined

/** Make an element. Text is always added as text, never as HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Readonly<Record<string, Attribute>> = {},
  ...children: readonly Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes))
    if (value === true) element.setAttribute(name, '')
    else if (value !== undefined && value !== false) element.setAttribute(name, String(value))
  element.append(...children.filter((child) => child !== false && child != null))
  return element
}

export function button(
  label: Child,
  click: (event: MouseEvent) => void,
  attributes: Readonly<Record<string, Attribute>> = {},
) {
  const element = h('button', { type: 'button', ...attributes }, label)
  element.addEventListener('click', click)
  return element
}

export function byId<T extends HTMLElement>(id: string, type: new () => T): T {
  const element = document.getElementById(id)
  if (!(element instanceof type)) throw new Error(`The page has no ${id}`)
  return element
}

/** Icons share one style. The paths are drawn on a grid of 20. */
const icons = {
  up: 'M5 12l5-5 5 5',
  down: 'M5 8l5 5 5-5',
  close: 'M5 5l10 10M15 5L5 15',
  plus: 'M10 4v12M4 10h12',
  minus: 'M4 10h12',
  copy: 'M7 7h9v9H7zM4 13V4h9',
  undo: 'M4 8h8a4 4 0 010 8H8M4 8l4-4M4 8l4 4',
  redo: 'M16 8H8a4 4 0 000 8h4M16 8l-4-4M16 8l-4 4',
  fit: 'M4 8V4h4M12 4h4v4M16 12v4h-4M8 16H4v-4',
  download: 'M10 4v9M6 9l4 4 4-4M4 16h12',
  frame: 'M4 4h12v12H4z',
  target: 'M10 3v14M3 10h14M10 6a4 4 0 100 8 4 4 0 000-8z',
} as const
export type Icon = keyof typeof icons

export function icon(name: Icon) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  svg.setAttribute('viewBox', '0 0 20 20')
  svg.setAttribute('aria-hidden', 'true')
  svg.classList.add('icon')
  path.setAttribute('d', icons[name])
  svg.append(path)
  return svg
}

export const iconButton = (
  name: Icon,
  label: string,
  click: (event: MouseEvent) => void,
  attributes: Readonly<Record<string, Attribute>> = {},
) =>
  button(icon(name), click, {
    'aria-label': label,
    title: label,
    class: 'icon-only',
    ...attributes,
  })

export function option(value: string, label: string, selected = false) {
  return new Option(label, value, selected, selected)
}
