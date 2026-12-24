import { byId, h, option } from '../app/dom.ts'
import type { Area } from '../app/protocol.ts'
import type { Address, PictureCalls, Point } from './work.ts'

export const element = (id: string) => byId(id, HTMLElement)
export const input = (id: string) => byId(id, HTMLInputElement)
const fields = ['x', 'y', 'width', 'height'] as const
export function setBox(area: Area) {
  for (const field of fields) input(field).value = String(area[field])
}
export function readBox(): Area {
  return {
    x: input('x').valueAsNumber,
    y: input('y').valueAsNumber,
    width: input('width').valueAsNumber,
    height: input('height').valueAsNumber,
  }
}
export function selector(
  file: File,
  info: PictureCalls['pictures']['give'],
  label: string,
  second: boolean,
  selected?: Address,
) {
  const { pages, frames, datasets } = info
  const choices = [...info.choices]
  let initial = second && choices.length > 1 ? 1 : 0
  const select = h('select', { 'aria-label': `${label} picture` })
  // A match may be past the first 100 frames or outside the list from inspect.
  if (selected) {
    initial = choices.findIndex(
      ({ choice }) =>
        choice.page === selected.page &&
        choice.frame === selected.frame &&
        choice.dataset === selected.dataset,
    )
    if (initial < 0) {
      initial = choices.length
      const { file: _, ...choice } = selected
      const name =
        choice.page !== undefined
          ? `Page ${choice.page}`
          : choice.frame !== undefined
            ? `Frame ${choice.frame}`
            : choice.dataset !== undefined
              ? `Dataset ${choice.dataset}`
              : 'Default picture'
      choices.push({ label: name, choice })
    }
  }
  for (const [i, item] of choices.entries()) select.add(option(String(i), item.label))
  if (pages) select.add(option('page', 'Page number…'))
  if (datasets > 1) select.add(option('dataset', 'Dataset number…'))
  if (frames > 1) select.add(option('frame', 'Frame number…'))
  select.hidden = select.options.length < 2
  select.selectedIndex = initial
  const number = h('input', { type: 'number', required: true, 'aria-label': `${label} number` })
  const update = () => {
    const key = select.value
    number.hidden = !['page', 'frame', 'dataset'].includes(key)
    number.min = key === 'page' ? '1' : '0'
    number.max = String(key === 'page' ? pages : (key === 'dataset' ? datasets : frames) - 1)
    number.value = number.min
  }
  update()
  select.onchange = update
  const line = h('div', { class: 'line' }, h('strong', {}, label), file.name, select, number)
  element('addresses').append(line)
  return () => {
    const key = select.value
    if (!number.hidden) {
      if (
        !Number.isInteger(number.valueAsNumber) ||
        number.valueAsNumber < Number(number.min) ||
        number.valueAsNumber > Number(number.max)
      )
        throw new Error('Enter a number in the range shown.')
      return { file, [key]: number.valueAsNumber }
    }
    const item = choices[Number(key)]
    if (!item) throw new Error('Select a picture.')
    return { file, ...item.choice }
  }
}

export function mark(frame: HTMLElement, box: Area, kind = '') {
  const m = h('div', { class: `mark ${kind}` })
  const pct = (n: number) => `${100 * n}%`
  Object.assign(m.style, {
    left: pct(box.x),
    top: pct(box.y),
    width: pct(box.width),
    height: pct(box.height),
  })
  frame.append(m)
  return m
}

export function draw(frame: HTMLElement, done: (start: Point, end: Point, click: boolean) => void) {
  frame.classList.add('draw')
  let start: Point | undefined
  let outline: HTMLElement | undefined
  const point = (event: PointerEvent) => {
    const rect = frame.getBoundingClientRect()
    const clamp = (n: number) => Math.max(0, Math.min(1 - Number.EPSILON, n))
    return {
      x: clamp((event.clientX - rect.left) / rect.width),
      y: clamp((event.clientY - rect.top) / rect.height),
    }
  }
  frame.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return
    frame.setPointerCapture(e.pointerId)
    start = point(e)
  }
  frame.onpointermove = (e) => {
    if (!start || !frame.hasPointerCapture(e.pointerId)) return
    const end = point(e)
    outline?.remove()
    outline = mark(frame, {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      width: Math.abs(start.x - end.x),
      height: Math.abs(start.y - end.y),
    })
  }
  frame.onlostpointercapture = () => {
    outline?.remove()
    start = undefined
  }
  frame.onpointerup = (e) => {
    if (!start || !frame.hasPointerCapture(e.pointerId)) return
    const end = point(e)
    const click =
      Math.abs(start.x - end.x) * frame.clientWidth < 4 &&
      Math.abs(start.y - end.y) * frame.clientHeight < 4
    done(start, end, click)
  }
}

// Use a relative path even when the name starts with a dash. Quote for a POSIX shell.
const path = ({ file, ...choice }: Address) => ({ file: `./${file.name}`, ...choice })
export const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`
export function viewCode(
  address: Address,
  model: string,
  area: Area,
  overview: string,
  part: string,
  width: number | undefined,
  draw: PictureCalls['detail']['give']['draw'],
) {
  const { file, ...flags } = path(address)
  const cmd = [
    'npx purejsimage view',
    quote(file),
    '--for',
    model,
    ...Object.entries(flags).map(([key, n]) => `--${key} ${n}`),
  ].join(' ')
  element('command').textContent = `${cmd}\n${cmd} --zoom ${fields.map((f) => area[f]).join(',')}`
  const options = `{ for: '${model}' }`
  const start = width
    ? `import { openPdfPages } from 'purejsimage/pdf-pages'
const paper = await openPdfPages(${JSON.stringify(file)})
const page = await paper.draw(${address.page}, { width: ${width} })
const view = await openView(page, ${options})
console.log(view.notes)`
    : `const view = await openView(${JSON.stringify(path(address))}, ${options})`
  const detail = draw
    ? `const zoom = await openView(await paper.draw(${address.page}, ${JSON.stringify(draw)}), ${options})
console.log(zoom.notes)
const part = zoom.overview
await zoom.close()`
    : `const part = await view.zoom(${JSON.stringify(area)})`
  element('code').textContent = `import { openView } from 'purejsimage'
import { writeFile } from 'node:fs/promises'

${start}
console.log(view.hidden, view.overview.tokens, view.overview.scale)
${detail}${width ? '\npaper.close()' : ''}
await writeFile('${overview}', view.overview.bytes, { flag: 'wx' })
await writeFile('${part}', part.bytes, { flag: 'wx' })
await view.close()`
}

export function comparisonCode(
  { before, after, options }: PictureCalls['changes']['ask'],
  drawing: PictureCalls['changes']['give']['drawing'],
) {
  const helper =
    drawing.before || drawing.after
      ? `import { openPdfPages } from 'purejsimage/pdf-pages'
async function draw(file, page, width) {
  const paper = await openPdfPages(file)
  try { return await paper.draw(page, { width }) } finally { paper.close() }
}
`
      : ''
  const chosen = (input: Address, width?: number) =>
    width
      ? `await draw(${JSON.stringify(path(input).file)}, ${input.page}, ${width})`
      : JSON.stringify(path(input))
  const code = `import { openImage } from 'purejsimage'
import { writeFile } from 'node:fs/promises'

${helper}const before = ${chosen(before, drawing.before)}
const after = ${chosen(after, drawing.after)}
const changes = openImage(after).compare({ with: before, ...${JSON.stringify(options, null, 2)} })
const [table, picture] = await Promise.all([changes.table(), changes.file()])
console.log(table.report)
await writeFile('comparison.png', picture.bytes, { flag: 'wx' })
await writeFile('changes.csv', table.toCSV(), { flag: 'wx' })`
  element('command').textContent = `node --input-type=module -e ${quote(code)}`
  element('code').textContent = code
}
