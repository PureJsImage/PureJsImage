import { button, h, icon } from '../app/dom.ts'
import type { Area } from '../app/protocol.ts'
import { draw, element, mark, setBox } from './controls.ts'
import type { PictureCalls, Point } from './work.ts'

const urls = new Set<string>()
export function url(blob: Blob) {
  const value = URL.createObjectURL(blob)
  urls.add(value)
  return value
}
export function clear() {
  for (const value of urls) URL.revokeObjectURL(value)
  urls.clear()
  element('answer').hidden = true
  for (const id of ['summary', 'panels', 'places', 'skips', 'report']) element(id).replaceChildren()
}
export const save = (href: string, download: string, label: string) =>
  h('a', { class: 'button', href, download }, icon('download'), label)
function panel(title: string, src: string, width: number, height: number) {
  const img = h('img', { src, alt: title, draggable: 'false' })
  const frame = h('div', { class: 'frame' }, img)
  frame.style.aspectRatio = `${width}/${height}`
  frame.style.setProperty('--fit', `${Math.min(Math.max(width, 280), (380 * width) / height)}px`)
  if (width < 280) frame.classList.add('small')
  const caption = h('figcaption', {}, h('span', {}, title))
  const stage = h('div', { class: 'stage' }, frame)
  const figure = h('figure', {}, caption, stage)
  element('panels').append(figure)
  return { figure, frame, img, caption, stage }
}

export function showPhoto(image: PictureCalls['overview']['give']['image'], part: boolean) {
  const { width, height, tokens, scale, blob, region } = image
  const src = url(blob)
  const filename = (part ? 'detail' : 'overview') + (blob.type === 'image/png' ? '.png' : '.jpg')
  const title = part ? 'Full detail' : 'Model overview'
  const { frame, figure, caption, stage } = panel(title, src, width, height)
  const actual = button(
    'Actual size',
    () => {
      const large = stage.classList.toggle('actual')
      actual.textContent = large ? 'Fit picture' : 'Actual size'
      actual.setAttribute('aria-label', `${actual.textContent} · ${title}`)
      stage.tabIndex = large ? 0 : -1
      if (large) {
        stage.scrollLeft = (width - stage.clientWidth) / 2
        stage.scrollTop = (height - stage.clientHeight) / 2
      }
    },
    { 'aria-label': `Actual size · ${title}` },
  )
  frame.style.setProperty('--pixels', `${width}px`)
  caption.append(actual)
  caption.append(save(src, filename, part ? 'Save detail' : 'Save overview'))
  const stats = `${width} × ${height} · About ${tokens} tokens · ${Number(scale.toPrecision(4))} file pixels per output pixel`
  const text = part
    ? `X ${region.x}, Y ${region.y} · ${region.width} × ${region.height} file pixels`
    : image.shows
  figure.append(h('span', { class: 'stats' }, stats), h('p', {}, text))
  if (part) setBox(region)
  return { frame, filename }
}

export function centered(point: Point, width: number, height: number): Area {
  const side = 320
  const start = (p: number, size: number) =>
    Math.max(0, Math.min(size - side, Math.floor(p - side / 2)))
  return {
    x: start(point.x, width),
    y: start(point.y, height),
    width: Math.min(side, width),
    height: Math.min(side, height),
  }
}

export function showChanges(
  result: PictureCalls['changes']['give'],
  ignore: Area[],
  skip: (a: Area) => void,
  remove: (i: number) => void,
) {
  const { rows, panels, flip, report } = result
  const [whole, ...places] = rows
  if (!whole) throw new Error('No comparison was returned.')
  const { width, height } = whole
  const { wide, tall, factor } = panels
  const src = url(result.image)
  const { different, noise } = whole
  const summary = element('summary')
  if (different === undefined || !Number.isFinite(different)) {
    summary.append(h('strong', {}, 'No pixels to compare. Remove a skipped area.'))
  } else {
    const percent = Number((different * 100).toPrecision(5))
    const share = different < 1 && percent === 100 ? 'Over 99.999%' : `${percent}%`
    if (noise === undefined) summary.append(h('strong', {}, `${share} of pixels changed`))
    else {
      // The report says it when paper, light or contrast differ in the whole picture.
      const everywhere = report
        .match(
          /(This picture (?:is|has) .*?|The two pictures differ .*?)\. The list of places/u,
        )?.[1]
        ?.replaceAll('This picture', 'After')
        .replaceAll('"with"', 'Before')
      const shows = report
        .match(
          /(A solid mark .*? can be missed|The list is full.*?|How small a change can be .*?)\./u,
        )?.[1]
        ?.replace('of this picture', 'in After')
      const headline = places.length
        ? `${report.includes('in at least') ? 'At least ' : ''}${places.length} likely change${places.length === 1 ? '' : 's'}`
        : `No local change stands out from ${everywhere ? 'that' : 'compression'}`
      if (everywhere) summary.append(h('p', {}, `${everywhere}. The places leave this out.`))
      summary.append(h('strong', {}, headline))
      summary.append(
        h(
          'p',
          {},
          `${share} of pixels differ. ${everywhere ? '' : 'Compression or resizing can change values across the picture. '}Estimated noise is ${noise} out of 255. ${shows ? `${shows}. ` : ''}Sharp edges can look changed.${/no colors, so a change of color/u.test(report) ? ' One picture has no colors, so a change of color alone is not listed.' : ''}`,
        ),
      )
    }
  }
  summary.append(
    h(
      'div',
      { class: 'line' },
      save(src, 'comparison.png', 'Save comparison'),
      save(url(new Blob([result.csv], { type: 'text/csv' })), 'changes.csv', 'Save CSV'),
    ),
  )
  const frames = ['Before', 'After', 'Difference'].map((title, i) => {
    const { frame, img } = panel(title, src, wide, tall)
    Object.assign(img.style, {
      position: 'absolute',
      width: `${(100 * panels.width) / wide}%`,
      maxWidth: 'none',
      height: `${(100 * panels.height) / tall}%`,
      left: `${(-100 * i * panels.stepX) / wide}%`,
      top: `${(-100 * i * panels.stepY) / tall}%`,
    })
    return frame
  })
  const relative = (area: Area) => ({
    x: area.x / (wide * factor),
    y: flip ? 1 - (area.y + area.height) / (tall * factor) : area.y / (tall * factor),
    width: area.width / (wide * factor),
    height: area.height / (tall * factor),
  })
  const describe = (a: Area) => `X ${a.x}, Y ${a.y} · ${a.width} × ${a.height}`
  for (const [i, a] of ignore.entries()) {
    for (const frame of frames) mark(frame, relative(a), 'skip')
    element('skips').append(button(`Restore ${describe(a)}`, () => remove(i)))
  }
  const list = h('div', { class: 'line' })
  const active: HTMLElement[] = []
  const buttons = places.map((row, i) => {
    const a = { x: row.x - whole.x, y: row.y - whole.y, width: row.width, height: row.height }
    return button(
      `${i + 1}. ${describe(row)}`,
      () => {
        for (const m of active.splice(0)) m.remove()
        for (const frame of frames) active.push(mark(frame, relative(a)))
        for (const [j, b] of buttons.entries()) b.setAttribute('aria-pressed', String(j === i))
        setBox(a)
        element('panels').scrollIntoView({ block: 'nearest' })
      },
      { 'aria-pressed': 'false' },
    )
  })
  list.append(...buttons)
  element('places').append(
    h('h2', {}, places.length ? 'Largest changes' : 'No places marked'),
    list,
    h(
      'p',
      {},
      (places.length ? 'Choose a place to mark it in both pictures. ' : '') +
        'Drag on a picture or enter pixels below to skip an area.' +
        (whole.x || whole.y ? ` Count from the overlap at X ${whole.x}, Y ${whole.y}.` : '') +
        (flip ? ' Count Y from the bottom.' : ''),
    ),
  )
  for (const frame of frames)
    draw(frame, (a, b, click) => {
      if (click) return
      const x = (p: Point) => Math.min(width - 1, Math.floor(p.x * wide * factor))
      const y = (p: Point) =>
        Math.min(height - 1, Math.floor((flip ? 1 - p.y : p.y) * tall * factor))
      skip({
        x: Math.min(x(a), x(b)),
        y: Math.min(y(a), y(b)),
        width: 1 + Math.abs(x(a) - x(b)),
        height: 1 + Math.abs(y(a) - y(b)),
      })
    })
  setBox({ x: 0, y: 0, width: 1, height: 1 })
  element('report').append(
    h('details', {}, h('summary', {}, 'Comparison report'), h('p', {}, report)),
  )
}
