import {
  bad,
  type Dict,
  integer,
  name,
  type Stream,
  stream,
  type Value,
} from '../readers/pdf/syntax.ts'
import type { Annotation } from './annotations.ts'
import { color, drawPath, frame, oval } from './border.ts'
import { appearance, fieldText } from './field-text.ts'
import { Path, point, rectangle } from './path.ts'
import { stringValue } from './pdf-string.ts'
import { list } from './state.ts'

function inherited(a: Annotation) {
  const { file } = a.page
  const parents: Dict[] = []
  let d: Value = a.d
  while (d instanceof Map) {
    if (parents.length >= 32 || parents.includes(d)) bad()
    parents.push(d)
    d = file.get(d.get('Parent'))
  }
  return (key: string) => file.get(parents.find((p) => p.has(key))?.get(key))
}

async function choices(a: Annotation, get: (key: string) => Value, combo: boolean) {
  const { page } = a
  const v = get('V'),
    options = list(get('Opt') ?? []),
    indices = list(get('I') ?? [])
  const values = Array.isArray(v) ? v : [v]
  page.room.take(128 * (options.length + indices.length + values.length))
  const selected = new Set<string>()
  for (const item of values) if (item !== null) selected.add(await stringValue(page, item))
  const ids = new Set(indices.map((i) => integer(page.file.get(i))))
  const start = integer(get('TI') ?? 0)
  const lines = []
  for (let i = 0; i < options.length; i++) {
    const option = page.file.get(options[i])
    const key = await stringValue(page, Array.isArray(option) ? option[0] : option)
    const chosen = ids.size
      ? ids.has(i) && (!selected.size || selected.has(key))
      : selected.has(key)
    if (combo ? !chosen : i < start) continue
    const text = Array.isArray(option) ? await stringValue(page, option[1]) : key
    lines.push({ text, selected: !combo && chosen })
    if (combo) return lines
  }
  if (combo || !options.length) return Array.from(selected, (text) => ({ text, selected: false }))
  return lines
}

function sign(a: Annotation, caption: string, rgb: number, size: number) {
  const { x, y, w, h, state } = a
  const r = Math.min(0.32 * Math.min(w, h), size ? size * 0.37 : Infinity),
    cx = x + w / 2,
    cy = y + h / 2 - r * 0.12
  state.dash = new Float64Array()
  state.width = 0.34 * r
  state.join = 'round'
  const p = (u: number, v: number) => point(state.matrix, cx + r * u, cy + r * v)
  const path = new Path()
  // ZapfDingbats captions used by Acrobat.
  if (caption === 'l') return drawPath(a, oval(a, cx, cy, r), undefined, rgb)
  if (caption === 'n')
    return drawPath(a, rectangle(state.matrix, cx - r, cy - r, 2 * r, 2 * r), undefined, rgb)
  if (caption === 'u' || caption === 'H') {
    const n = caption === 'H' ? 10 : 4
    for (let i = 0; i < n; i++) {
      const angle = (2 * Math.PI * i) / n,
        k = n === 10 && i % 2 ? 0.45 : 1
      const v = p(k * Math.sin(angle), k * Math.cos(angle))
      if (i) path.line(v)
      else path.move(v)
    }
    return drawPath(a, path, undefined, rgb)
  }
  if ('5678'.includes(caption)) {
    path.move(p(-1, -1))
    path.line(p(1, 1))
    path.move(p(-1, 1))
    path.line(p(1, -1))
  } else {
    path.move(p(-1, 0))
    path.line(p(-0.32, -0.8))
    path.line(p(1, 1))
  }
  drawPath(a, path, rgb)
}

const drawn = 'Drawn from the form value. Font and size can vary by viewer.'
const changed = 'The saved appearance differs from the form value. Drew the value.'
const stale =
  'The saved appearance differs from the form value. Drew the saved appearance. Check the field in a viewer.'
export async function field(
  a: Annotation,
  normal: Value,
  obj: Stream | undefined,
  saved: (obj: Stream, keep?: (actual: string) => boolean) => Promise<void>,
) {
  const { page, d, state, warn } = a
  const { file } = page
  const get = inherited(a)
  const form = file.get(page.root.get('AcroForm'))
  const fallback = (key: string) =>
    get(key) ?? (form instanceof Map ? file.get(form.get(key)) : null)
  const refresh = form instanceof Map && file.get(form.get('NeedAppearances')) === true
  const ft = name(get('FT')),
    flags = integer(get('Ff') ?? 0)
  const mk = file.get(d.get('MK'))
  const attr = (key: string) => (mk instanceof Map ? file.get(mk.get(key)) : null)
  const push = ft === 'Btn' && !!(flags & 65536),
    radio = ft === 'Btn' && !!(flags & 32768)
  const password = ft === 'Tx' && !!(flags & 8192)
  const value = get('V')
  const caption = ft === 'Btn' ? await stringValue(page, attr('CA')) : ''
  const button = ft === 'Btn' && !push
  const combo = !!(flags & 131072)
  const listBox = ft === 'Ch' && !combo
  const lines = ft === 'Ch' ? await choices(a, get, combo) : []
  let text = push ? caption : ft === 'Tx' ? await stringValue(page, value) : ''
  const max = ft === 'Tx' ? integer(get('MaxLen') ?? 0) : 0
  if (max && text.length > max) {
    const chars = Array.from(text)
    if (chars.length > max) {
      warn('The form value exceeds MaxLen. Check the full value in a viewer.')
      text = chars.slice(0, max).join('')
    }
  }
  if (password) text = '•'.repeat(Array.from(text).length)
  const as = name(file.get(d.get('AS')))
  const v = name(value)
  const on =
    v !== undefined && v !== 'Off' && (!radio || (normal instanceof Map ? normal.has(v) : as === v))
  let checked = as ? as !== 'Off' : on
  if (button && v && as && (checked !== on || (checked && v !== as))) {
    if (obj && !refresh) {
      warn(stale)
      page.reader?.squares.field(a.box, checked)
      return saved(obj)
    }
    checked = on
    warn(changed)
    obj = undefined
  }
  if (button && !as && v && normal instanceof Map) {
    obj = stream(file.get(normal.get(on ? v : 'Off')))
  }
  // One appearance for both states does not say which one it is.
  if (button) page.reader?.squares.field(a.box, as || v || !obj ? checked : undefined)
  if (obj && password) {
    // Even invisible text or ActualText in a saved stream could expose a password.
    warn('Drew dots for the form value. Ignored the saved password appearance.')
    obj = undefined
  }
  if (obj) {
    if (button || (!text && ft !== 'Tx' && ft !== 'Ch') || (ft === 'Tx' && value === null)) {
      if ((refresh || v) && !as && !caption)
        warn('Check the form value in a viewer. Kept the saved appearance.')
      return saved(obj)
    }
    const expected = ft === 'Ch' ? lines.map((l) => l.text).join('') : text
    let rebuild = false
    const source = obj
    await page.detail(
      () =>
        saved(source, (actual) => {
          if (actual === expected.replace(/\r\n?|\n/gu, '')) {
            if (listBox) warn('Kept the saved appearance. Check the selected options in a viewer.')
            return true
          }
          rebuild = refresh
          warn(
            listBox
              ? 'Check the selected options in a viewer. ' +
                  (rebuild ? 'Drew the form value.' : 'Drew the saved appearance.')
              : rebuild
                ? changed
                : stale,
          )
          return !rebuild
        }),
      () => {
        warn('Damaged saved appearance. Used the form value.')
        rebuild = true
      },
    )
    if (!rebuild) return
  }
  if (!['Tx', 'Ch', 'Btn'].includes(ft ?? '') || (push && !caption)) {
    warn('Annotation without a normal appearance skipped. Check the field in a viewer.')
    return
  }
  const style = await appearance(a, fallback('DA'), push ? 1 : fallback('Q'))
  state.clip = { shape: a.box, parent: undefined }
  const t = frame(a, color(a, attr('BC')), color(a, attr('BG')), radio)
  if (button) {
    if (checked) sign(a, caption || (radio ? 'l' : '4'), style.rgb, style.size)
    if (radio && !as && v && v !== 'Off' && !(normal instanceof Map))
      warn('Cannot identify the selected radio button. Check the original form.')
  } else {
    const multiline = ft === 'Tx' && !!(flags & 4096)
    if (ft !== 'Ch')
      for (const part of multiline ? text.split(/\r\n?|\n/u) : [text.replace(/[\r\n]/gu, ' ')])
        lines.push({ text: part, selected: false })
    if (lines.some((l) => l.text))
      await fieldText(a, {
        style,
        resources: fallback('DR'),
        inset: Math.min(2 * Math.max(1, t), a.w / 4, a.h / 4),
        lines,
        multiline,
        list: listBox,
        cells: flags & 16777216 ? max : 0,
      })
  }
  warn(drawn)
}
