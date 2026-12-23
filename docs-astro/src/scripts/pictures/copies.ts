import type { Client } from '../app/client.ts'
import { byId, h } from '../app/dom.ts'
import { chosen, dropped } from '../app/files.ts'
import type { LocalFile } from '../app/protocol.ts'
import { element, input, quote } from './controls.ts'
import { save, url } from './panels.ts'
import { results } from './results.ts'

export type Job = (
  run: (client: Client, signal: AbortSignal) => Promise<void>,
  keep?: boolean,
) => Promise<void>

function example(folder: string, of?: File, maxChecks?: number) {
  const name = of && `./${of.name}`
  const options = {
    maxEntriesPerFile: 1024,
    ...(name ? { of: name } : {}),
    ...(maxChecks ? { maxChecks } : {}),
  }
  element('command').textContent =
    `npx purejsimage copies ${quote(folder)}${name ? ` --of ${quote(name)}` : ''}${maxChecks ? ` --max-checks ${maxChecks}` : ''}`
  element('code').textContent = `import { findCopies } from 'purejsimage'

const result = await findCopies(${JSON.stringify(folder)}, ${JSON.stringify(options, null, 2)})
console.log(JSON.stringify(result, null, 2))`
}
async function samples(signal: AbortSignal) {
  const names = ['small.jpg', 'crop.jpg', 'turned.jpg', 'paper.pdf', 'left.jpg', 'right.jpg']
  return Promise.all(
    ['hubble-galaxy.jpg', ...names].map(async (name, i) => {
      const path = i ? '/demo-data/app/copies/' : '/assets/readme/'
      const response = await fetch(path + name, { signal, credentials: 'omit' })
      if (!response.ok) throw new Error('The sample could not be loaded. Try again.')
      return { name, input: new File([await response.blob()], name) }
    }),
  )
}
export function startCopies(
  job: Job,
  say: (text: string) => void,
  ready: (value: boolean) => void,
) {
  let files: readonly LocalFile[] = []
  let index = new File([], 'copies.index')
  let of: File | undefined
  let crop: File | undefined
  let dispose = () => {}
  const groups = element('groups'),
    locate = element('locate')
  function question(file?: File) {
    of = file
    groups.setAttribute('aria-pressed', String(!of))
    locate.setAttribute('aria-pressed', String(!!of))
    element('needle').textContent = of?.name ?? 'or drop one picture here'
  }
  async function run(client: Client, maxChecks?: number) {
    if (!files.length) {
      say('Choose a folder or files to search.')
      return
    }
    const result = await client.call(
      'search',
      { files, index, ...(of ? { of } : {}), ...(maxChecks ? { maxChecks } : {}) },
      { part: say },
    )
    index = result.index
    const { report } = result
    const count = of ? report.places.length : report.groups.length
    const noun = of ? 'place' : 'group'
    element('summary').append(
      h('strong', {}, `${count} ${noun}${count === 1 ? '' : 's'}`),
      h(
        'div',
        { class: 'line' },
        save(url(result.csv), 'copies.csv', 'Save CSV'),
        save(url(result.json), 'copies.json', 'Save JSON'),
      ),
    )
    const more = maxChecks ? undefined : () => void job((c) => run(c, 1024))
    dispose = results(report, files, client, job, more, of)
    const root = files[0]?.name.split('/')[0]
    example(
      root && files.every((f) => f.name.startsWith(`${root}/`)) ? `./${root}` : './photos',
      of,
      maxChecks,
    )
    element('answer').hidden = false
    say(
      `${files.length} file${files.length === 1 ? '' : 's'}${report.reused ? ` · ${report.reused} reused from the index` : ''}${of ? '' : ` · ${report.files.length} picture${report.files.length === 1 ? '' : 's'}`}`,
    )
  }
  function collect(get: (signal: AbortSignal) => Promise<readonly LocalFile[]>, sample = false) {
    void job(async (client, signal) => {
      ready(false)
      files = []
      index = new File([], 'copies.index')
      if (of === crop || sample) question()
      crop = undefined
      element('crop').hidden = true
      element('addresses').replaceChildren()
      say('Listing files…')
      const selected = await get(signal)
      signal.throwIfAborted()
      if (!selected.length) throw new Error('Choose a folder with pictures in it.')
      files = selected
      crop = sample ? files.find((f) => f.name === 'crop.jpg')?.input : undefined
      element('crop').hidden = !crop
      element('addresses').textContent = sample
        ? 'Sample · Galaxy and satellite views'
        : `${files.length} file${files.length === 1 ? '' : 's'} selected`
      ready(true)
      await run(client)
    })
  }
  function ask(file?: File) {
    if (byId('controls', HTMLFieldSetElement).disabled) return
    question(file)
    void job((c) => run(c))
  }
  for (const [id, trigger] of [
    ['folder', 'directory'],
    ['files', 'choose'],
    ['of', 'ask'],
  ] as const) {
    const picker = input(id)
    element(trigger).onclick = () => picker.click()
    picker.onchange = () => {
      const list = Array.from(picker.files ?? [])
      picker.value = ''
      if (!list.length) return
      if (id === 'of') ask(list[0])
      else collect(async () => chosen(list))
    }
  }
  groups.onclick = () => ask()
  locate.onclick = () => input('of').click()
  element('run').onclick = () => void job((c) => run(c))
  element('crop').onclick = () => ask(crop)
  element('sample').onclick = () => collect(samples, true)
  const main = element('main'),
    query = element('query'),
    drop = element('drop')
  main.ondragover = (e) => {
    e.preventDefault()
    const single = e.target instanceof Node && query.contains(e.target)
    drop.classList.toggle('active', !single)
    query.classList.toggle('active', single)
  }
  main.ondragleave = () => {
    drop.classList.remove('active')
    query.classList.remove('active')
  }
  main.ondrop = (e) => {
    e.preventDefault()
    drop.classList.remove('active')
    query.classList.remove('active')
    const data = e.dataTransfer
    if (!data) return
    if (byId('controls', HTMLFieldSetElement).disabled) return
    if (e.target instanceof Node && query.contains(e.target)) {
      if (data.files.length !== 1) return say('Drop one picture in the search field.')
      ask(data.files[0])
    } else collect((signal) => dropped(data, signal))
  }
  return () => {
    dispose()
    dispose = () => {}
  }
}
