import type { Client } from '../app/client.ts'
import { button, h } from '../app/dom.ts'
import type { Area } from '../app/protocol.ts'
import { mark } from './controls.ts'
import type { Job } from './copies.ts'
import { explainError } from './errors.ts'
import type { Entry } from './search.ts'
import type { Address } from './work.ts'

// Read only pictures near the viewport. One decode at a time keeps the peak bounded.
export function previews(client: Client) {
  const pending = new Map<Element, () => Promise<void>>()
  const load = new WeakMap<Element, () => Promise<void>>()
  const urls = new Map<Element, string>()
  const visible = new Set<Element>()
  const stop = new AbortController()
  let running = false
  async function draw() {
    if (running) return
    running = true
    for (const [target, read] of pending) {
      pending.delete(target)
      await read()
    }
    running = false
  }
  function release(target: Element) {
    const url = urls.get(target)
    if (url) URL.revokeObjectURL(url)
    urls.delete(target)
    target.querySelector('img')?.remove()
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const read = load.get(target)
        if (read && isIntersecting) {
          visible.add(target)
          if (!urls.has(target)) pending.set(target, read)
        } else {
          visible.delete(target)
          pending.delete(target)
        }
      }
      void draw()
    },
    { rootMargin: '400px' },
  )
  function thumbnail(entry: Entry, address: Address, label: HTMLElement, box?: Area) {
    const { width, height } = entry
    const frame = h('div', { class: 'mini' })
    frame.style.aspectRatio = `${width}/${height}`
    frame.style.width = `min(100%, ${(138 * width) / height}px)`
    const outer = h('div', { class: 'preview' }, frame)
    const title = label.textContent
    load.set(frame, async () => {
      try {
        const { blob, page, flipX, flipY } = await client.call(
          'previewCopy',
          { address, pdf: entry.format.toLowerCase() === 'pdf' },
          { signal: stop.signal },
        )
        if (stop.signal.aborted || !frame.isConnected) return
        if (page !== undefined) label.textContent = `${title} · page ${page}`
        if (box && !frame.querySelector('.mark'))
          mark(frame, {
            x: (flipX ? width - box.x - box.width : box.x) / width,
            y: (flipY ? height - box.y - box.height : box.y) / height,
            width: box.width / width,
            height: box.height / height,
          })
        release(frame)
        const src = URL.createObjectURL(blob)
        urls.set(frame, src)
        for (const old of urls.keys()) {
          if (urls.size <= 32) break
          if (!visible.has(old) && old !== frame) release(old)
        }
        frame.prepend(h('img', { src, alt: '' }))
      } catch (e) {
        if (stop.signal.aborted) return
        observer.unobserve(frame)
        outer.replaceChildren(h('details', {}, h('summary', {}, 'Preview unavailable'), String(e)))
      }
    })
    observer.observe(frame)
    return outer
  }
  return {
    thumbnail,
    close() {
      stop.abort()
      observer.disconnect()
      pending.clear()
      for (const key of urls.keys()) release(key)
    },
  }
}

// Large matches open a piece at a time. Every file pixel has at least one screen pixel.
export function zoom(job: Job, address: Address, box: Area) {
  const trigger = document.activeElement
  const side = 2048
  const across = Math.ceil(box.width / side),
    total = across * Math.ceil(box.height / side)
  const output = h('div', { class: 'magnify' })
  let url = ''
  const dialog = h(
    'dialog',
    { 'aria-label': 'Full size' },
    h(
      'div',
      { class: 'line' },
      button('Close', () => dialog.close()),
      address.file.name,
    ),
    output,
  )
  function close() {
    URL.revokeObjectURL(url)
    dialog.remove()
    if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true })
  }
  dialog.onclose = close
  dialog.className = 'copy-zoom'
  function show(i: number) {
    const dx = (i % across) * side,
      dy = Math.floor(i / across) * side
    const area = {
      x: box.x + dx,
      y: box.y + dy,
      width: Math.min(side, box.width - dx),
      height: Math.min(side, box.height - dy),
    }
    void job(async (client, signal) => {
      output.replaceChildren()
      try {
        const { blob } = await client.call('previewCopy', { address, area })
        url = URL.createObjectURL(blob)
        const img = h('img', {
          src: url,
          width: area.width,
          height: area.height,
          alt: 'Matching area at full size',
        })
        const controls = h(
          'div',
          { class: 'line' },
          `X ${area.x}, Y ${area.y} · ${area.width} × ${area.height} pixels`,
        )
        if (total > 1)
          controls.append(
            button('Previous', () => zoomPart(i - 1), { disabled: i === 0 }),
            `${i + 1} of ${total}`,
            button('Next', () => zoomPart(i + 1), { disabled: i + 1 === total }),
          )
        output.append(controls, h('div', { class: 'scroll', tabindex: 0 }, img))
      } catch (e) {
        if (signal.aborted) return
        const text = e instanceof Error ? e.message : String(e)
        output.append(
          explainError(text, undefined).message,
          h('details', {}, h('summary', {}, 'Error details'), text),
        )
      }
      document.body.append(dialog)
      dialog.showModal()
    }, true)
  }
  function zoomPart(i: number) {
    dialog.onclose = () => {
      URL.revokeObjectURL(url)
      dialog.onclose = close
      show(i)
    }
    dialog.close()
  }
  show(0)
}
