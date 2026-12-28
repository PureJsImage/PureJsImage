import { type Row, readResult, record, type Status } from '../../../benchmark/isolates/result.ts'
import { example } from '../data/runtime-example.ts'

export const tasks = [
  ['cite', 'PDF citation', 'Find 23.4 in a 768 byte PDF and return a 279 × 45 crop.'],
  ['thumbnail', 'JPEG thumbnail', 'Resize a 1,534,636 byte JPEG from 6000 × 4000 to 800 × 533.'],
  ['page', 'PDF page', 'Render page 1 of the 768 byte PDF as an 800 × 400 PNG.'],
  [
    'plane',
    'TIFF plane',
    'Read plane 2 of a 348,510 byte TIFF. Its red values sum to 270,532,608.',
  ],
] as const

export const statusText: Record<Status, string> = {
  ok: '✓ Passed',
  wrong: '× Wrong answer',
  refused: '⊘ Refused',
  'missing-capability': '! Missing capability',
  failed: '× Failed',
  timeout: '◷ Timeout',
  killed: '× Killed',
  skipped: '↷ Skipped',
  untested: '? Untested',
}
export const metrics = [
  [
    'guestSampleBytes',
    'Guest',
    'Largest sample of used V8 heap and backing storage in the agent isolate.',
  ],
  [
    'hostSampleBytes',
    'Host',
    'Largest sample of used V8 heap and backing storage in the host isolate.',
  ],
  [
    'processPeakRssBytes',
    'Peak RSS',
    'High water mark of the runtime process, including code, files, native allocations and startup.',
  ],
  [
    'managedRequiredBytes',
    'Managed',
    'Upper bound on buffers the library counts for this operation.',
  ],
  ['loadMs', 'Load', 'Time to load the job module, where recorded separately.'],
  [
    'firstMs',
    'First',
    'First call in each fresh runtime. A dynamic Worker loads the guest during this call.',
  ],
  ['warmMs', 'Warm', 'Later calls in the same runtime. Each call contributes one time.'],
] as const
type Metric = (typeof metrics)[number][0]

function values(row: Row, key: Metric) {
  if (row.status !== 'ok') return []
  if (key === 'warmMs') return row.timing?.warmMs ?? []
  const value = key === 'loadMs' || key === 'firstMs' ? row.timing?.[key] : row.memory?.[key]
  return value == null ? [] : [value]
}

export function reading(rows: Row[], key: Metric) {
  const all = rows.flatMap((row) => values(row, key)).sort((a, b) => a - b)
  const scale = key.endsWith('Ms') ? 1 : 1048576
  const unit = scale === 1 ? 'ms' : 'MiB'
  const format = (n: number) => (n > 0 && n / scale < 0.01 ? '<0.01' : (n / scale).toFixed(2))
  const min = all.at(0)
  const max = all.at(-1)
  if (min === undefined || max === undefined) {
    const reasons = new Set(rows.map((row) => row.reason ?? row.unavailable[key]).filter(Boolean))
    return { value: '· Missing', detail: [...reasons].join('. ') || 'No reading for this measure.' }
  }
  const center = Math.floor(all.length / 2)
  const median =
    all.length % 2 ? (all[center] ?? min) : ((all[center - 1] ?? min) + (all[center] ?? max)) / 2
  return {
    value: format(median),
    detail:
      all.length === 1
        ? `${format(min)} ${unit} in one reading.`
        : `${format(median)} ${unit} median. Range ${format(min)} to ${format(max)} ${unit} across ${all.length} readings.${scale === 1 ? '' : ` (${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')} bytes)`}`,
  }
}

// Only the fixed example has one configuration per host and task. Local trials stay separate.
export function groups(job: string) {
  return Array.from(
    Map.groupBy(
      example.rows.filter((row) => row.job === job),
      (row) => row.mode,
    ).values(),
  )
}

function sameTrial(a: Row, b: Row) {
  return (
    a.status === 'ok' &&
    b.status === 'ok' &&
    a.job === b.job &&
    a.mode === b.mode &&
    a.location === b.location &&
    a.pass === b.pass &&
    a.input.sha256 === b.input.sha256 &&
    a.input.bytes === b.input.bytes &&
    a.bundle?.sha256 === b.bundle?.sha256 &&
    a.bundle?.bytes === b.bundle?.bytes &&
    a.bundle?.version === b.bundle?.version &&
    a.api === b.api &&
    a.destination === b.destination &&
    a.check?.kind === b.check?.kind &&
    a.check?.digest === b.check?.digest &&
    a.settings &&
    b.settings &&
    Object.keys(a.settings).length === Object.keys(b.settings).length &&
    Object.entries(a.settings).every(([key, v]) => b.settings?.[key] === v)
  )
}

function readLocal(raw: unknown) {
  if (!record(raw) || !Array.isArray(raw.rows))
    throw Error('Choose a runtime matrix JSON file with rows.')
  readResult({ ...raw, rows: [] })
  if (raw.rows.length > 1000) throw Error('Choose a run with at most 1,000 rows.')
  const rows: Row[] = []
  let skipped = 0
  for (const candidate of raw.rows) {
    try {
      const [row] = readResult({ schema: raw.schema, rows: [candidate] }).rows
      if (row && tasks.some(([id]) => id === row.job)) rows.push(row)
      else skipped++
    } catch {
      skipped++
    }
  }
  if (!rows.length) throw Error('No valid rows for these four tasks. Check the file and its units.')
  return { rows, skipped }
}

function element(id: string) {
  const node = document.getElementById(id)
  if (!node) throw Error(`Missing element ${id}`)
  return node
}

export function startMatrix() {
  const dialog = element('reading')
  const file = element('local-run')
  const task = element('task')
  if (
    !(
      dialog instanceof HTMLDialogElement &&
      file instanceof HTMLInputElement &&
      task instanceof HTMLSelectElement
    )
  )
    return
  const notice = element('import-status')
  const local = element('local-results')
  let rows: Row[] = []
  let selection = 0
  const show = (group: Row[], index: number, imported = false) => {
    const first = group[0]
    const metric = metrics[index]
    if (!metric || !first) return
    const [key, label, scope] = metric
    element('measure').textContent = `${first.mode} · ${first.job} · ${label}`
    element('range').textContent = reading(group, key).detail
    element('scope').textContent = scope
    element('pair').textContent =
      `Guest · ${reading(group, 'guestSampleBytes').value}   /   Host · ${reading(group, 'hostSampleBytes').value} (MiB)`
    const matches = imported ? example.rows.filter((row) => sameTrial(row, first)) : []
    element('matched').textContent = imported
      ? matches.length
        ? `Matching pilot example. ${reading(matches, key).detail}`
        : 'No matching pilot trial. Check the input, bundle, settings and output.'
      : ''
    const command = element('reproduce')
    command.hidden = imported
    element('input-info').textContent =
      `${first.input.id} · ${first.input.bytes.toLocaleString('en-US')} bytes · ${first.location}${first.bundle?.version ? ` · ${first.bundle.version}` : ''}`
    if (!imported)
      element('command').textContent =
        `npm run bench:isolates -- --jobs ${first.job} --modes ${first.mode} --trials 3 --calls 3`
    element('copy-status').textContent = ''
    try {
      element('raw').textContent = JSON.stringify(group, null, 2)
    } catch {
      element('raw').textContent = 'The file nests too many values to display the full row.'
    }
    dialog.showModal()
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-metric]')) {
    button.disabled = false
    button.onclick = () =>
      show(groups(task.value)[Number(button.dataset.group)] ?? [], Number(button.dataset.metric))
  }
  element('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(element('command').textContent ?? '')
      element('copy-status').textContent = 'Copied.'
    } catch {
      element('copy-status').textContent = 'Select the command and copy it manually.'
    }
  }
  const update = () => {
    for (const section of document.querySelectorAll<HTMLElement>('[data-task]'))
      section.hidden = section.dataset.task !== task.value
    local.hidden = rows.length === 0
    const body = element('local-body')
    body.replaceChildren()
    const selected = rows.filter((row) => row.job === task.value)
    element('local-title').textContent = selected.length
      ? 'Local trials · select a reading to check for a match'
      : 'No local trials for this task.'
    for (const row of selected) {
      const tr = document.createElement('tr')
      const name = document.createElement('th')
      name.scope = 'row'
      const limit = row.settings?.limitMB
      name.textContent = `${row.mode}${typeof limit === 'number' ? ` (${limit} MB)` : ''} · ${row.location} · ${row.pass} ${row.trial}`
      tr.append(name)
      tr.insertCell().textContent = [
        statusText[row.status],
        row.reason,
        !row.expected ? 'Unexpected' : '',
      ]
        .filter(Boolean)
        .join(' · ')
      metrics.forEach(([key, label], index) => {
        const button = document.createElement('button')
        button.textContent = reading([row], key).value
        button.classList.toggle('missing', button.textContent.includes('Missing'))
        button.setAttribute('aria-label', `${row.mode} ${label} ${button.textContent}`)
        button.onclick = () => show([row], index, true)
        tr.insertCell().append(button)
      })
      body.append(tr)
    }
  }
  task.onchange = update
  file.onchange = async () => {
    const token = ++selection
    const input = file.files?.[0]
    if (!input) return
    rows = []
    update()
    notice.textContent = 'Reading on this device…'
    try {
      if (input.size > 2 * 1024 * 1024) throw Error('Choose a JSON file up to 2 MiB.')
      const text = await input.text()
      if (selection !== token) return
      const result = readLocal(JSON.parse(text))
      rows = result.rows
      task.value = rows[0]?.job ?? 'cite'
      notice.textContent = `Loaded ${rows.length} rows. Skipped ${result.skipped} invalid or unrelated rows.`
      update()
    } catch (error) {
      if (selection === token)
        notice.textContent =
          error instanceof SyntaxError
            ? 'Invalid JSON. Choose a runtime matrix file.'
            : error instanceof Error
              ? error.message
              : 'Could not read the file.'
    }
    if (selection === token) file.value = ''
  }
  element('restore').onclick = () => {
    selection++
    rows = []
    file.value = ''
    task.value = 'cite'
    element('raw').textContent = ''
    element('input-info').textContent = ''
    notice.textContent = 'Restored the example.'
    update()
    task.focus()
  }
  for (const choice of document.querySelectorAll<HTMLInputElement>('input[name="design"]')) {
    choice.onchange = () => {
      for (const panel of document.querySelectorAll<HTMLElement>('[data-design]'))
        panel.hidden = panel.dataset.design !== choice.value
    }
  }
  element('hint').hidden = false
  element('controls').hidden = false
  element('design').hidden = false
  element('binding').hidden = true
  update()
}
