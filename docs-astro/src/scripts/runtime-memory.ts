import { type Row, readResult, record, type Status } from '../../../benchmark/isolates/result.ts'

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
  ['guestSampleBytes', 'Guest memory', 'Largest V8 heap and backing storage sample in the guest.'],
  ['hostSampleBytes', 'Host memory', 'Largest V8 heap and backing storage sample in the host.'],
  ['processPeakRssBytes', 'Peak RSS', 'High water mark for the process, including startup.'],
  ['managedRequiredBytes', 'Managed', 'Buffer bound for one library call.'],
  ['loadMs', 'Load', 'Time to load the job. In isolated-vm this includes setup and compilation.'],
  ['firstMs', 'First', 'First call, including dynamic Worker guest startup.'],
  ['warmMs', 'Warm', 'All calls after the first in each trial.'],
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
    return {
      value: '· Not measured',
      detail: [...reasons].join('. ') || 'This run has no number for this measure.',
    }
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

export function columns(rows: Row[]) {
  const shown = metrics.filter(([key]) => rows.some((row) => values(row, key).length > 0))
  const missing = metrics.filter((metric) => !shown.includes(metric)).map(([, name]) => name)
  return {
    shown,
    note:
      missing.length && rows.length ? `Not measured for this table · ${missing.join(', ')}.` : '',
  }
}

const names = new Map([
  ['node', 'Node.js, one file'],
  ['node-public', 'Node.js, npm import'],
  ['bun', 'Bun'],
  ['deno', 'Deno'],
  ['bare', 'Node.js vm'],
  ['direct', 'Worker'],
  ['agent', 'Worker, guest runs it'],
  ['binding', 'Worker, host runs it'],
])

export function runtime(row: Row) {
  const name = names.get(row.mode) ?? row.mode
  const limit = row.settings?.limitMB
  return typeof limit === 'number'
    ? `${name} (${limit} ${row.mode === 'cgroup' ? 'MiB' : 'MB'})`
    : name
}

export function groups(rows: Row[]) {
  return Array.from(Map.groupBy(rows, runtime).values())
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
  const { configuration } = readResult({ ...raw, rows: [] })
  const planned = configuration?.planned
  const incomplete =
    typeof planned === 'number' && Number.isSafeInteger(planned) && raw.rows.length < planned
      ? `Incomplete run. The file has ${raw.rows.length} of ${planned} planned rows. `
      : ''
  if (raw.rows.length > 1000) throw Error('Choose a run with at most 1,000 rows.')
  const rows: Row[] = []
  let unrelated = false
  for (const candidate of raw.rows) {
    try {
      const [row] = readResult({ schema: raw.schema, rows: [candidate] }).rows
      if (row && tasks.some(([id]) => id === row.job)) rows.push(row)
      else unrelated = true
    } catch {
      // Keep valid trials even if one row is damaged.
    }
  }
  if (!rows.length)
    throw Error(
      incomplete +
        (unrelated
          ? 'No supported tasks in this run. Try npm run bench:isolates -- --jobs thumbnail --out run.json'
          : 'No valid rows. Check the file and its units.'),
    )
  return { rows, skipped: raw.rows.length - rows.length, incomplete }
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
  let opening = 0
  let recorded: Row[] | undefined
  const load = async () => {
    if (!recorded) {
      const response = await fetch('/benchmarks/memory/results.json')
      if (!response.ok) throw Error()
      recorded = readResult(await response.json()).rows
    }
    return recorded
  }
  const show = async (index: number, source: number | Row) => {
    const token = ++opening
    const imported = typeof source !== 'number'
    let group: Row[]
    if (imported) group = [source]
    else {
      try {
        const all = await load()
        if (token !== opening) return
        group = groups(all.filter((row) => row.job === task.value))[source] ?? []
      } catch {
        if (token === opening) notice.textContent = 'Could not load the recorded trials. Try again.'
        return
      }
    }
    const first = group[0]
    const metric = metrics[index]
    if (!metric || !first) return
    const [key, label, scope] = metric
    element('measure').textContent = `${runtime(first)} · ${first.job} · ${label}`
    element('range').textContent = reading(group, key).detail
    element('scope').textContent = scope
    if (first.mode === 'cgroup' && key === 'processPeakRssBytes')
      element('scope').append(
        ' RSS can exceed the limit because it includes shared pages charged to other cgroups.',
      )
    element('pair').hidden = !columns(group).shown.some(
      ([key]) => key === 'guestSampleBytes' || key === 'hostSampleBytes',
    )
    element('pair').textContent =
      `Guest · ${reading(group, 'guestSampleBytes').value}   /   Host · ${reading(group, 'hostSampleBytes').value} (MiB)`
    const comparison = element('matched')
    comparison.textContent = imported ? 'Checking recorded trials…' : ''
    const command = element('reproduce')
    command.hidden = imported
    element('input-info').textContent =
      `${first.input.id} · ${first.input.bytes.toLocaleString('en-US')} bytes · ${first.location}${first.bundle?.version ? ` · ${imported ? 'package' : 'checkout package'} version ${first.bundle.version}` : ''}`
    element('copy-status').textContent = ''
    try {
      element('raw').textContent = JSON.stringify(group, null, 2)
    } catch {
      element('raw').textContent = 'Too many nested values to show.'
    }
    dialog.showModal()
    if (!imported) return
    try {
      const matches = (await load()).filter((row) => sameTrial(row, first))
      if (token === opening)
        comparison.textContent = matches.length
          ? `Matching recorded trial. The match ignores engine versions and machine details. ${reading(matches, key).detail}`
          : 'No matching recorded trial. Check inputs, settings and output.'
    } catch {
      if (token === opening) comparison.textContent = 'Recorded comparison unavailable.'
    }
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-metric]')) {
    button.disabled = false
    button.onclick = () =>
      show(Number(button.dataset.metric), Number(button.closest('tr')?.dataset.group))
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
    opening++
    for (const section of document.querySelectorAll<HTMLElement>('[data-task]'))
      section.hidden = section.dataset.task !== task.value
    local.hidden = rows.length === 0
    const body = element('local-body')
    body.replaceChildren()
    const selected = rows.filter((row) => row.job === task.value)
    element('local-title').textContent = selected.length
      ? 'Local trials · select a reading'
      : 'No local trials for this task.'
    const { shown, note } = columns(selected)
    element('local-note').textContent = note
    const headings = element('local-head')
    headings.replaceChildren()
    for (const label of ['Runtime', 'Result', ...shown.map(([, label]) => label)]) {
      const cell = document.createElement('th')
      cell.scope = 'col'
      cell.textContent = label
      headings.append(cell)
    }
    for (const row of selected) {
      const tr = document.createElement('tr')
      const name = document.createElement('th')
      name.scope = 'row'
      name.textContent = `${runtime(row)} · ${row.location} · ${row.pass} ${row.trial}`
      tr.append(name)
      tr.insertCell().textContent = [
        statusText[row.status],
        row.reason,
        !row.expected ? 'Unexpected' : '',
      ]
        .filter(Boolean)
        .join(' · ')
      shown.forEach((metric) => {
        const [key, label] = metric
        const button = document.createElement('button')
        button.textContent = reading([row], key).value
        button.classList.toggle('missing', button.textContent.includes('Not measured'))
        button.setAttribute('aria-label', `${runtime(row)} ${label} ${button.textContent}`)
        button.onclick = () => show(metrics.indexOf(metric), row)
        const cell = tr.insertCell()
        cell.classList.toggle('sample', key === 'guestSampleBytes' || key === 'hostSampleBytes')
        cell.append(button)
      })
      body.append(tr)
    }
  }
  const restoreTask = () => {
    const job = location.hash.slice(1)
    if (!rows.length && tasks.some(([id]) => id === job)) task.value = job
    update()
  }
  const selectTask = () => {
    history.replaceState(history.state, '', `#${task.value}`)
    update()
  }
  task.onchange = selectTask
  window.addEventListener('pageshow', restoreTask)
  window.addEventListener('pagehide', () => {
    selection++
    opening++
    dialog.close()
  })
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
      notice.textContent =
        result.incomplete + (rows.length === 1 ? 'Loaded 1 row.' : `Loaded ${rows.length} rows.`)
      if (result.skipped) notice.textContent += ` Skipped ${result.skipped} (invalid or unrelated).`
      if (rows.some((row) => row.job === task.value)) update()
      else {
        task.value = rows[0]?.job ?? 'cite'
        selectTask()
      }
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
    if (location.hash) history.replaceState(history.state, '', location.pathname + location.search)
    notice.textContent = 'Restored the recorded run.'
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
  restoreTask()
}
