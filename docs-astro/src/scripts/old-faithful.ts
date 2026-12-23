import { recordAction } from './recipe-events.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'

async function compress(file: Blob, maxBytes: number): Promise<Blob> {
  const worker = new Worker(new URL('./old-faithful-worker-entry.ts', import.meta.url), {
    type: 'module',
  })
  try {
    return await new Promise<Blob>((resolve, reject) => {
      worker.onerror = worker.onmessageerror = () => reject(new Error('Worker unavailable'))
      worker.onmessage = (event: MessageEvent<unknown>) => {
        if (!isDedicatedWorkerMessage(event)) return
        const blob = event.data
        if (blob instanceof Blob && blob.type === 'image/jpeg' && blob.size <= maxBytes) {
          resolve(blob)
        } else {
          reject(new Error('Compression failed'))
        }
      }
      worker.postMessage({ file, maxBytes })
    })
  } finally {
    worker.terminate()
  }
}

function describe(file: Blob, image: HTMLImageElement) {
  return `${file.size.toLocaleString('en-US')} bytes\n${image.naturalWidth} × ${image.naturalHeight}`
}

export function startOldFaithful() {
  const start = document.querySelector<HTMLAnchorElement>('#try-faithful')
  const heading = document.querySelector<HTMLElement>('#upload-title')
  const limit = document.querySelector<HTMLSelectElement>('#faithful-limit')
  const target = document.querySelector('#faithful-target')
  const code = document.querySelector('#faithful-bytes')
  const run = document.querySelector<HTMLButtonElement>('#faithful-run')
  const sample = document.querySelector<HTMLAnchorElement>('#faithful-sample')
  const original = document.querySelector<HTMLImageElement>('#faithful-original')
  const result = document.querySelector<HTMLImageElement>('#faithful-result')
  const compare = document.querySelector<HTMLElement>('#faithful-compare')
  const before = document.querySelector<HTMLButtonElement>('#faithful-before')
  const after = document.querySelector<HTMLButtonElement>('#faithful-after')
  const inputSize = before?.querySelector('span')
  const outputSize = after?.querySelector('span')
  const status = document.querySelector<HTMLOutputElement>('#faithful-status')
  const save = document.querySelector<HTMLAnchorElement>('#faithful-save')
  if (
    !start ||
    !heading ||
    !limit ||
    !target ||
    !code ||
    !run ||
    !sample ||
    !original ||
    !result ||
    !compare ||
    !before ||
    !after ||
    !inputSize ||
    !outputSize ||
    !status ||
    !save
  )
    return

  const expand = document.querySelector<HTMLButtonElement>('#faithful-expand')
  if (expand) {
    expand.hidden = false
    expand.addEventListener('click', () => {
      const open = expand.getAttribute('aria-expanded') !== 'true'
      expand.setAttribute('aria-expanded', String(open))
      expand.textContent = open ? 'Hide code' : 'Show code'
    })
  }

  const poster = original.src
  let file: Blob | undefined

  const show = (output: boolean) => {
    before.setAttribute('aria-pressed', String(!output))
    after.setAttribute('aria-pressed', String(output))
    original.hidden = output
    result.hidden = !output
  }

  const reset = () => {
    show(false)
    compare.hidden = true
    save.hidden = true
    save.removeAttribute('href')
    if (result.src) URL.revokeObjectURL(result.src)
    result.removeAttribute('src')
    run.textContent = 'Compress JPEG'
    status.textContent = 'Compress Old Faithful in your browser.'
  }

  const changeLimit = () => {
    reset()
    const kb = Number(limit.value) / 1000
    target.textContent = `${kb} KB`
    code.textContent = `${kb}_000`
  }

  const runDemo = async () => {
    if (limit.disabled) return
    reset()
    limit.disabled = true
    run.setAttribute('aria-disabled', 'true')
    run.textContent = 'Working…'
    const maxBytes = Number(limit.value)
    try {
      if (!file) {
        status.textContent = 'Loading Old Faithful…'
        const response = await fetch(sample.href)
        if (!response.ok) throw new Error('Sample unavailable')
        file = await response.blob()
        original.src = URL.createObjectURL(file)
        await original.decode()
      }
      status.textContent = 'Compressing in your browser…'
      const jpeg = await compress(file, maxBytes)
      result.src = URL.createObjectURL(jpeg)
      await result.decode()
      inputSize.textContent = describe(file, original)
      outputSize.textContent = describe(jpeg, result)
      show(true)
      compare.hidden = false
      save.href = result.src
      save.download = `old-faithful-${maxBytes / 1000}kb.jpg`
      save.hidden = false
      run.textContent = 'Run again'
      status.textContent = `${((1 - jpeg.size / file.size) * 100).toFixed(1)}% smaller`
      recordAction('demo_success')
    } catch {
      reset()
      if (file) URL.revokeObjectURL(original.src)
      file = undefined
      original.src = poster
      status.textContent = 'Couldn’t compress Old Faithful. Retry or try your own JPEG.'
      run.textContent = 'Retry'
    } finally {
      run.removeAttribute('aria-disabled')
      limit.disabled = false
    }
  }

  start.addEventListener('click', (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    heading.focus({ preventScroll: true })
    heading.scrollIntoView({ block: 'start' })
    void runDemo()
  })
  run.addEventListener('click', runDemo)
  before.addEventListener('click', () => show(false))
  after.addEventListener('click', () => show(true))
  limit.addEventListener('change', changeLimit)
  limit.disabled = false
  run.disabled = false
  changeLimit()
}
