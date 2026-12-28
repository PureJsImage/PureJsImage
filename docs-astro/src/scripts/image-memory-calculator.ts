import type { ManagedMemory as Plan } from '../../../src/convert/index.ts'
import { estimateBuffers, examples, formatMiB } from '../utils/image-memory-calculator.ts'
import type { Action, Reply, Resize } from './image-memory-worker.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'

function resultField(id: string) {
  const field = document.getElementById(`memory-${id}`)
  if (!field) throw new Error(`Missing calculator output: ${id}`)
  return field
}

export function startImageMemoryCalculator() {
  startResize()
  const form = document.getElementById('memory-calculator')
  if (!(form instanceof HTMLFormElement)) return

  const result = resultField('result')
  const jump = resultField('jump')
  const chart = resultField('chart')
  const error = resultField('error')
  const update = () => {
    const fields = new FormData(form)
    const jobs = Number(fields.get('jobs'))
    const budgetMiB = Number(fields.get('budgetMiB'))
    let buffers: ReturnType<typeof estimateBuffers>
    try {
      buffers = estimateBuffers({
        sourceWidth: Number(fields.get('sourceWidth')),
        sourceHeight: Number(fields.get('sourceHeight')),
        outputWidth: Number(fields.get('outputWidth')),
        outputHeight: Number(fields.get('outputHeight')),
        channels: Number(fields.get('channels')),
        depth: Number(fields.get('depth')),
        extraCopy: fields.has('extraCopy'),
        jobs,
        budgetMiB,
      })
    } catch (cause) {
      if (!(cause instanceof RangeError)) throw cause
      result.hidden = true
      jump.textContent = 'Check your settings ↓'
      jump.setAttribute('href', '#memory-error')
      error.textContent = cause.message
      return
    }
    error.textContent = ''
    const { source, output, copy, perJob, total, budget, capacity, bytesPerPixel } = buffers
    const room = budget - total
    const jobLabel = jobs === 1 ? 'job' : 'jobs'
    jump.textContent = `See estimate · ${formatMiB(total)} ↓`
    jump.setAttribute('href', '#memory-heading')
    jump.hidden = false
    resultField('total').textContent = formatMiB(total)
    resultField('bytes').textContent =
      `${total.toLocaleString('en-US')} bytes for ${jobs} ${jobLabel}`
    resultField('room').textContent =
      room === 0
        ? 'Exactly at the pixel budget'
        : `${formatMiB(Math.abs(room))} ${room < 0 ? 'over' : 'left in'} the ${budgetMiB.toLocaleString('en-US')} MiB budget`
    resultField('room').classList.toggle('over', room < 0)
    resultField('capacity').textContent =
      capacity === 0
        ? 'Even one job exceeds this budget. Try smaller dimensions or a larger budget.'
        : `${capacity.toLocaleString('en-US')} ${capacity === 1 ? 'job fits' : 'jobs fit'} in this pixel budget.`

    // Repeat the source, copy and output once per job on a common budget scale.
    const scale = Math.max(total, budget)
    chart.style.setProperty('--fill', `${(total / scale) * 100}%`)
    chart.style.setProperty('--over', `${(Math.max(0, -room) / scale) * 100}%`)
    chart.style.setProperty('--job', `${100 / jobs}%`)
    chart.style.setProperty('--source-end', `${(source / perJob) * 100}%`)
    chart.style.setProperty('--copy-end', `${((source + copy) / perJob) * 100}%`)

    resultField('source').textContent = formatMiB(source)
    resultField('copy-row').hidden = copy === 0
    resultField('copy').textContent = formatMiB(copy)
    resultField('output').textContent = formatMiB(output)
    resultField('per-job').textContent = formatMiB(perJob)
    resultField('format').textContent =
      `${bytesPerPixel} ${bytesPerPixel === 1 ? 'byte' : 'bytes'} per pixel in each buffer. This estimate excludes process overhead and codec memory.`
    result.hidden = false
  }

  form.addEventListener('input', update)
  form.addEventListener('submit', (event) => event.preventDefault())
  for (const button of form.querySelectorAll('button[data-example]')) {
    button.addEventListener('click', () => {
      const example = examples[Number(button.getAttribute('data-example'))]
      if (!example) return
      for (const [key, value] of Object.entries(example.settings)) {
        const control = form.elements.namedItem(key)
        if (control instanceof HTMLInputElement && typeof value === 'boolean')
          control.checked = value
        else if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement)
          control.value = String(value)
      }
      update()
    })
  }
  update()
}

const mib = 1024 * 1024

function showPlans(collect: Plan, drain: Plan) {
  const body = resultField('buffers')
  body.replaceChildren()
  function row(name: string, first: string, second: string) {
    const line = document.createElement('tr')
    const title = document.createElement('th')
    title.scope = 'row'
    title.textContent = name
    line.append(title)
    line.insertCell().textContent = first
    line.insertCell().textContent = second
    body.append(line)
  }
  const kinds = new Set([...collect.buffers, ...drain.buffers].map((b) => b.kind))
  const names: Partial<Record<Plan['buffers'][number]['kind'], string>> = {
    icc: 'Color profile (ICC)',
    trials: 'Quality trials',
  }
  for (const kind of kinds) {
    const amount = (plan: Plan) => {
      const buffers = plan.buffers.filter((b) => b.kind === kind)
      return buffers.length ? formatMiB(buffers.reduce((sum, b) => sum + b.bytes, 0)) : 'None'
    }
    row(names[kind] ?? kind.replaceAll('-', ' '), amount(collect), amount(drain))
  }
  const total = (plan: Plan) =>
    plan.requiredBytes === undefined ? 'Unknown' : formatMiB(plan.requiredBytes)
  row('Total', total(collect), total(drain))
  row('Budget', collect.status, drain.status)
  resultField('plans').hidden = false
}

function exampleCode(bytes: number, recipe: string, drain: boolean) {
  return `import { convert } from 'purejsimage/convert'

// file is a File or Blob
const recipe = ${recipe}
const options = {
  maxManagedBytes: ${bytes},
  limits: { maxPixels: 32000000, maxInputBytes: 33554432 }
}
${
  drain
    ? `let size = 0
const sink = {
  async write(chunk) { size += chunk.length },
  async close() {}, async abort() {}
}
await convert(file, recipe, { ...options, sink })`
    : `const { bytes } = await convert(file, recipe, options)`
}`
}

function startResize() {
  const form = resultField('live')
  const file = resultField('file')
  const choice = resultField('sample')
  const limit = resultField('limit')
  const target = resultField('target')
  const height = resultField('height')
  const fileLimit = resultField('file-limit')
  const preview = resultField('preview')
  const run = resultField('run')
  if (
    !(
      height instanceof HTMLInputElement &&
      fileLimit instanceof HTMLInputElement &&
      target instanceof HTMLInputElement &&
      choice instanceof HTMLSelectElement &&
      form instanceof HTMLFormElement &&
      file instanceof HTMLInputElement &&
      limit instanceof HTMLInputElement &&
      preview instanceof HTMLImageElement &&
      run instanceof HTMLButtonElement
    )
  )
    return
  const cancel = resultField('cancel')
  const status = resultField('status')
  const retry = resultField('drain')
  const verify = resultField('verify')
  const code = resultField('code')
  const info = resultField('result-info')
  let current: AbortController | undefined
  let sample: Blob | undefined
  let referenceBudget = 0
  let digest = ''
  let canDrain = false
  let unknown = false
  let format = ''
  let recipe = ''

  const stop = () => {
    current?.abort()
    current = undefined
    cancel.hidden = true
    run.disabled = false
  }
  const clear = (message: string) => {
    stop()
    if (preview.src) URL.revokeObjectURL(preview.src)
    preview.removeAttribute('src')
    preview.hidden = true
    resultField('plans').hidden = true
    resultField('copied').textContent = ''
    retry.hidden = true
    verify.hidden = true
    info.textContent = ''
    digest = ''
    canDrain = false
    unknown = false
    status.textContent = message
  }
  const start = async (action: Action) => {
    if (current || !form.reportValidity()) return
    if (action === 'collect') clear('')
    const maxManagedBytes = action === 'reference' ? referenceBudget : limit.valueAsNumber * mib
    const input = file.files?.[0]
    if (input && (!input.size || input.size > 32 * mib)) {
      status.textContent = 'Choose a nonempty JPEG or PNG up to 32 MiB.'
      file.focus()
      return
    }
    if (Boolean(height.value) !== Boolean(fileLimit.value)) {
      status.textContent = 'Set both the fixed height and file limit, or clear both fields.'
      const missing = height.value ? fileLimit : height
      missing.closest('details')?.setAttribute('open', '')
      missing.focus()
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    current = controller
    run.disabled = true
    retry.hidden = true
    verify.hidden = true
    cancel.hidden = false
    cancel.focus()
    const finish = (message: string) => {
      stop()
      status.textContent = message
      status.focus()
    }
    try {
      if (!input && !sample) {
        status.textContent = 'Loading the sample…'
        const response = await fetch(choice.value, { signal })
        if (!response.ok)
          throw new Error('Could not load the sample. Retry or choose your own file.')
        const blob = await response.blob()
        if (signal.aborted) return
        sample = blob
      }
      status.textContent =
        action === 'reference'
          ? 'Collecting a separate reference…'
          : action === 'drain'
            ? 'Draining and hashing the image…'
            : 'Checking both memory plans…'
      const worker = new Worker(new URL('./image-memory-worker.ts', import.meta.url), {
        type: 'module',
      })
      signal.addEventListener('abort', () => worker.terminate(), { once: true })
      worker.onerror = () => {
        if (!signal.aborted) finish('Could not run the worker. Retry the resize.')
      }
      worker.onmessage = (event: MessageEvent<Reply>) => {
        if (signal.aborted || !isDedicatedWorkerMessage(event)) return
        const { data } = event
        if (data.type === 'plans') {
          resultField('source-info').textContent = data.source
          recipe = data.recipe
          format = data.format
          code.textContent = exampleCode(maxManagedBytes, recipe, false)
          showPlans(data.collect, data.drain)
          canDrain = data.drain.status === 'fits'
          unknown = data.collect.status === 'unknown'
          referenceBudget =
            Math.max(
              16,
              Math.ceil((data.collect.requiredBytes ?? 0) / mib),
              maxManagedBytes / mib + 1,
            ) * mib
          status.textContent = 'Trying to collect the image…'
          return
        }
        if (data.type === 'error') {
          retry.hidden = !(action === 'collect' && data.refused && canDrain)
          const advice = !retry.hidden
            ? 'Retry without keeping the output.'
            : unknown
              ? 'Choose a smaller target or another image.'
              : data.refused
                ? 'Increase the budget or choose a smaller image.'
                : ''
          const sizes =
            data.required === undefined
              ? ''
              : `Needs ${formatMiB(data.required)} with ${formatMiB(maxManagedBytes)} available.`
          finish(
            [data.refused ? 'Refused.' : 'Resize failed.', sizes, advice, data.message]
              .filter(Boolean)
              .join(' '),
          )
          return
        }
        if (data.preview) {
          preview.src = URL.createObjectURL(data.preview)
          preview.hidden = false
          preview.alt =
            action === 'reference'
              ? `${format} from the separate reference resize`
              : `Preview of the collected ${format}`
        }
        const size = `${data.dimensions} px · ${data.bytes.toLocaleString('en-US')} bytes`
        if (action === 'reference') {
          finish(
            `Reference at ${formatMiB(maxManagedBytes)} · ${size}. ${data.digest === digest ? 'SHA-256 matches the drained image.' : 'SHA-256 differs from the drained image.'}`,
          )
          return
        }
        info.textContent = `${size} · SHA-256 ${data.digest}`
        if (action === 'drain') {
          digest = data.digest
          verify.hidden = referenceBudget > 128 * mib
          resultField('cost').textContent =
            `Run again at ${formatMiB(referenceBudget)} to compare SHA-256 and preview the reference. This collects the whole image and uses extra browser memory for display.`
          finish(
            verify.hidden
              ? 'Drained. The reference needs more than the 128 MiB demo limit.'
              : 'Drained. No output chunks were kept.',
          )
        } else finish('Collected. The browser uses extra memory to display this preview.')
      }
      const source = input ?? sample
      if (!source) throw Error('Choose a file or a sample.')
      const width = target.valueAsNumber
      if (action === 'drain') code.textContent = exampleCode(maxManagedBytes, recipe, true)
      const fixed = height.value
        ? { height: height.valueAsNumber, maxBytes: fileLimit.valueAsNumber }
        : undefined
      worker.postMessage({
        action,
        file: source,
        maxManagedBytes,
        width,
        ...(fixed && { fixed }),
      } satisfies Resize)
    } catch (error) {
      if (!signal.aborted)
        finish(error instanceof Error ? error.message : 'Could not start the resize.')
    }
  }
  form.onsubmit = (event) => {
    event.preventDefault()
    void start('collect')
  }
  retry.onclick = () => void start('drain')
  resultField('reference').onclick = () => void start('reference')
  cancel.onclick = () => {
    clear('Cancelled. You can run the resize again.')
    run.focus()
  }
  form.onreset = () => {
    sample = undefined
    clear('Reset to Old Faithful and 8 MiB.')
    run.focus()
  }
  form.oninput = (event) => {
    if (event.target === choice) {
      file.value = ''
      sample = undefined
      target.value = choice.selectedIndex === 1 ? '160' : choice.selectedIndex === 2 ? '400' : '800'
    }
    if (event.target === file && file.files?.length) {
      choice.selectedIndex = -1
      sample = undefined
      target.value = '800'
    }
    if (event.target === file && !file.files?.length) choice.selectedIndex = 0
    clear('Settings changed. Run the resize again.')
  }
  for (const preset of form.querySelectorAll<HTMLButtonElement>('[data-budget]')) {
    preset.onclick = () => {
      limit.value = preset.dataset.budget ?? ''
      clear(`Budget set to ${limit.value} MiB. Run the resize again.`)
    }
  }
  resultField('copy-code').onclick = async () => {
    try {
      await navigator.clipboard.writeText(code.textContent ?? '')
      resultField('copied').textContent = 'Copied.'
    } catch {
      resultField('copied').textContent = 'Select the code and copy it manually.'
    }
  }
  window.addEventListener('pagehide', () => {
    sample = undefined
    clear('Run the resize again.')
  })
}
