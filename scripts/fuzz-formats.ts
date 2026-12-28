/**
 * Open many damaged files of the formats that only some apps use. Each one must end in a result or
 * an ImageError, within the limits for time and memory.
 *
 *   node scripts/fuzz-formats.ts [--cases 512] [--seed 7] [--jobs 4] [--minutes 60] [--filter psd]
 *     [--files folder] [--save artifacts/fuzz-crashes]
 *   node scripts/fuzz-formats.ts --check      open the undamaged files
 *   node scripts/fuzz-formats.ts --repeat artifacts/fuzz-crashes/psd-123.bin
 *
 * --cases counts damaged files for each format. Files run in child processes, so that an endless
 * loop or a full memory is a finding and does not end the run.
 */
import { type ChildProcess, fork } from 'node:child_process'
import { globSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { decodeJbig2 } from '../src/compression/jbig2.ts'
import { convert, ImageError, inspect, openImage } from '../src/index.ts'
import { objects, packedPdf, pdf, twoPages } from '../tests/helpers/pdf.ts'
import { makeDng } from '../tests/support/dng.ts'
import { bytes, makePsd, u16, u32 } from '../tests/support/make-psd.ts'
import { type Random, seeded, seedOf } from '../tests/support/programs/random.ts'

const { values: options } = parseArgs({
  options: {
    cases: { type: 'string', default: '512' },
    seed: { type: 'string', default: '1592598566' },
    jobs: { type: 'string', default: '4' },
    minutes: { type: 'string', default: '600' },
    filter: { type: 'string', default: '' },
    files: { type: 'string' },
    save: { type: 'string', default: 'artifacts/fuzz-crashes' },
    repeat: { type: 'string' },
    check: { type: 'boolean', default: false },
    child: { type: 'boolean', default: false },
  },
})

const formats = ['pdf', 'jbig2', 'psd', 'exr', 'dng', 'htj2k'] as const
type Format = (typeof formats)[number]
const endings: Readonly<Record<string, Format>> = {
  '.pdf': 'pdf',
  '.jb2': 'jbig2',
  '.jbig2': 'jbig2',
  '.psd': 'psd',
  '.psb': 'psd',
  '.exr': 'exr',
  '.dng': 'dng',
  '.jhc': 'htj2k',
  '.jph': 'htj2k',
  '.j2c': 'htj2k',
}
/** The process may need this much, and one file this long. The limits below allow far less. */
const maxBytes = 1_000_000_000
const slowMs = 10_000
const limits = {
  maxPixels: 4_000_000,
  maxDecodedBytes: 64_000_000,
  maxWorkingBytes: 128_000_000,
}

const layered = (compression: 0 | 1 | 2 | 3, big: boolean) => {
  const plane = (seed: number) => Uint8Array.from({ length: 30 }, (_, i) => (i * seed) & 255)
  return makePsd({
    width: 6,
    height: 5,
    depth: 8,
    compression,
    big,
    planes: [1, 2, 3, 5].map(plane),
    transparent: true,
    resources: [[1005, bytes(u16(72), u16(0))]],
    layers: [
      {
        name: 'layer',
        width: 6,
        height: 5,
        channels: [-1, 0, 1, 2, -2].map((id) => [id, plane(id + 7)] as const),
        mask: bytes(...[0, 0, 5, 6].map(u32), 0, 0, 0, 0),
      },
    ],
  })
}

/** Undamaged files, each with a name that stays the same. */
function originals(format: Format): readonly (readonly [name: string, data: Uint8Array])[] {
  const made: Readonly<Record<Format, readonly (readonly [string, Uint8Array])[]>> = {
    pdf: [
      ['one', pdf()],
      ['two', twoPages()],
      ['packed', packedPdf(false)],
      ['hybrid', packedPdf(true)],
      ['empty', objects(['<</Type/Catalog>>'])],
    ],
    psd: ([0, 1, 2, 3] as const).flatMap((compression) =>
      [false, true].map((big) => [`${compression}-${big}`, layered(compression, big)] as const),
    ),
    dng: [
      ['plain', makeDng()],
      ['wide', makeDng({ width: 64, height: 48, pixels: new Uint8Array(64 * 48 * 2).fill(37) })],
    ],
    jbig2: [],
    exr: [],
    htj2k: [],
  }
  const folders = [
    'tests/fixtures',
    'docs-astro/public/demo-data',
    ...(options.files ? [options.files] : []),
  ]
  const files = folders
    .flatMap((folder) => globSync(`${folder}/**/*`))
    .filter((file) => {
      if (endings[extname(file).toLowerCase()] !== format) return false
      // The results of a folder job have a folder for each PDF, with its name.
      const stats = statSync(file)
      return stats.isFile() && stats.size < 400_000
    })
    .sort()
  return [
    ...made[format],
    ...files.map((file) => [basename(file), new Uint8Array(readFileSync(file))] as const),
  ]
}

const numbers = [0, 1, 2, 0x7f, 0xff, 0x7fff, 0xffff, 0x10000, 0x7fffffff, 0x80000000, 0xffffffff]

function damage(input: Uint8Array, other: Uint8Array, random: Random): Uint8Array {
  let data = new Uint8Array(input)
  const at = (length: number) => Math.floor(random() * Math.max(1, length))
  // Most of what decides the size of a picture stands at the start of a file.
  const place = () => at(random() < 0.4 ? Math.min(data.length, 512) : data.length)
  for (let step = 1 + at(1 + at(4)); step > 0; step--) {
    const start = place()
    const kind = at(9)
    if (kind < 3) data[start] = (data[start] ?? 0) ^ (1 << at(8))
    else if (kind === 3) data[start] = at(256)
    else if (kind === 4) data = data.slice(0, start)
    else if (kind === 5) data.fill(random() < 0.5 ? 0 : 255, start, start + 1 + at(64))
    else if (kind === 6) data.copyWithin(start, place(), place() + at(256))
    else if (kind === 7) data.set(other.subarray(start, start + at(data.length - start)), start)
    else {
      const view = new DataView(data.buffer)
      const value = numbers[at(numbers.length)] ?? 0
      const little = random() < 0.5
      if (random() < 0.5 && start + 4 <= data.length) view.setUint32(start, value, little)
      else if (start + 2 <= data.length) view.setUint16(start, value & 0xffff, little)
    }
  }
  if (random() < 0.3) {
    // Numbers in the text of a PDF or in the attributes of another format.
    const digits = [...data.keys()].filter((i) => (data[i] ?? 0) >= 48 && (data[i] ?? 0) <= 57)
    const digit = digits[at(digits.length)]
    if (digit !== undefined) data[digit] = 48 + at(10)
  }
  return data
}

/** Every way in that takes a file, for one damaged file. */
async function open(format: Format, data: Uint8Array, random: Random): Promise<void> {
  if (format === 'jbig2') {
    decodeJbig2(data)
    return
  }
  const { datasetCount = 1, datasets, image } = await inspect(data, { limits })
  const dataset = Math.floor(random() * Math.max(1, Math.min(datasetCount, 40)))
  // Without a number a file opens the way most callers open it.
  const choice = dataset || random() < 0.5 ? { dataset } : {}
  const picture = random() < 0.5
  try {
    await read(choice, picture)
  } catch (error) {
    if (!(error instanceof ImageError) || error.code !== 'CHOOSE_PLANE') throw error
    await read({ ...choice, at: { channel: 0 } }, picture)
  }

  async function read(from: { dataset?: number; at?: { channel: number } }, whole: boolean) {
    if (whole) {
      await convert(data, { format: 'png', ...from }, { limits })
      return
    }
    const [wide, high] = datasets?.[dataset]?.axes ?? []
    const width = wide?.length ?? image?.width ?? 1
    const height = high?.length ?? image?.height ?? 1
    const x = Math.floor(random() * width)
    const y = Math.floor(random() * height)
    await openImage(data, { ...from, limits })
      .region({ x, y, width: Math.min(64, width - x), height: Math.min(64, height - y) })
      .pixels()
  }
}

/** The same number always makes the same damaged file. */
function made(format: Format, number: number, files: ReturnType<typeof originals>) {
  const random = seeded(seedOf(`${format}-${number}`, Number(options.seed)))
  const pick = () => files[Math.floor(random() * files.length)] ?? files[0]
  const [first, second] = [pick(), pick()]
  if (!first || !second) throw Error(`There is no ${format} file to damage`)
  return { name: first[0], data: damage(first[1], second[1], random), random }
}

interface Finding {
  readonly format: Format
  readonly number: number
  readonly file?: string
  readonly problem: string
}
interface Progress {
  readonly done: number
  readonly opened: number
  readonly finding?: Finding
}

async function child(format: Format, start: number, end: number): Promise<void> {
  const files = originals(format)
  let peak = 0
  for (let number = start; number < end; number++) {
    const { name, data, random } = made(format, number, files)
    const begin = performance.now()
    let opened = 0
    let problem: string | undefined
    try {
      await open(format, data, random)
      opened = 1
    } catch (error) {
      if (!(error instanceof ImageError))
        problem = error instanceof Error ? (error.stack ?? error.message) : String(error)
    }
    const time = performance.now() - begin
    const used = process.resourceUsage().maxRSS * 1024
    if (time > slowMs) problem ??= `took ${Math.round(time)} ms`
    if (used > maxBytes && peak <= maxBytes) problem ??= `needed ${Math.round(used / 1e6)} MB`
    peak = used
    const finding = problem ? { format, number, file: name, problem } : undefined
    process.send?.({ done: number, opened, ...(finding ? { finding } : {}) } satisfies Progress)
    // A process that needed much memory cannot show the next case that does.
    if (peak > maxBytes) break
  }
  process.disconnect?.()
}

if (options.child) {
  process.once('message', (task: { format: Format; start: number; end: number }) => {
    void child(task.format, task.start, task.end)
  })
} else if (options.repeat) {
  const format = formats.find((name) => basename(options.repeat ?? '').startsWith(name))
  if (!format) throw Error('The file name starts with its format, such as psd-123.bin')
  const start = performance.now()
  const data = new Uint8Array(readFileSync(options.repeat))
  await open(format, data, seeded(Number(options.seed))).then(
    () => console.log('It opens.'),
    (error: unknown) => console.log(error),
  )
  console.log(`${Math.round(performance.now() - start)} ms`)
} else if (options.check) await checkOriginals()
else await campaign()

/** Undamaged files have to open, or a run would only test the first check of a reader. */
async function checkOriginals(): Promise<void> {
  for (const format of formats) {
    if (!format.includes(options.filter)) continue
    for (const [name, data] of originals(format))
      for (const half of [0, 0.75])
        await open(format, data, () => half).catch((error: unknown) =>
          console.log(format, name, half ? 'region' : 'convert', String(error).slice(0, 200)),
        )
  }
}

async function campaign(): Promise<void> {
  const cases = Number(options.cases)
  const size = 200
  const tasks: { format: Format; start: number; end: number }[] = []
  // One part of each format after the other, so that a short run touches all of them.
  for (let start = 0; start < cases; start += size)
    for (const format of formats)
      if (format.includes(options.filter))
        tasks.push({ format, start, end: Math.min(cases, start + size) })
  const counts = new Map<Format, { files: number; opened: number; findings: number }>()
  const seen = new Set<string>()
  const stop = performance.now() + Number(options.minutes) * 60_000
  mkdirSync(options.save, { recursive: true })

  const report = (finding: Finding) => {
    const count = counts.get(finding.format)
    if (count) count.findings++
    // The first lines of the stack tell two causes apart.
    const cause = `${finding.format} ${finding.problem
      .split('\n')
      .slice(0, 3)
      .join(' | ')
      .replace(/\d+ (ms|MB)/u, '$1')}`
    if (seen.has(cause)) return
    seen.add(cause)
    const { data } = made(finding.format, finding.number, originals(finding.format))
    const path = join(options.save, `${finding.format}-${finding.number}.bin`)
    writeFileSync(path, data)
    console.log(JSON.stringify({ ...finding, bytes: data.length, path }))
  }

  const run = (task: (typeof tasks)[number]) =>
    new Promise<void>((resolve) => {
      let next = task.start
      let timer: NodeJS.Timeout | undefined
      let problem = ''
      const process: ChildProcess = fork(
        import.meta.filename,
        ['--child', '--seed', options.seed, ...(options.files ? ['--files', options.files] : [])],
        {
          execArgv: ['--max-old-space-size=700', '--disable-warning=ExperimentalWarning'],
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        },
      )
      const watch = () => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          problem = 'did not end'
          process.kill('SIGKILL')
        }, slowMs * 2)
      }
      watch()
      process.on('message', ({ done, opened, finding }: Progress) => {
        watch()
        next = done + 1
        const count = counts.get(task.format) ?? { files: 0, opened: 0, findings: 0 }
        counts.set(task.format, count)
        count.files++
        count.opened += opened
        if (finding) report(finding)
      })
      process.once('exit', (code, signal) => {
        clearTimeout(timer)
        if (next < task.end) {
          // It ended early on purpose after a file that needed much memory, or it broke.
          if (code !== 0) {
            const count = counts.get(task.format) ?? { files: 0, opened: 0, findings: 0 }
            counts.set(task.format, { ...count, files: count.files + 1 })
            report({
              format: task.format,
              number: next,
              problem: problem || `ended the process (${signal ?? code})`,
            })
            next++
          }
          if (next < task.end) tasks.unshift({ ...task, start: next })
        }
        resolve()
      })
      process.send(task)
    })

  await Promise.all(
    Array.from({ length: Number(options.jobs) }, async () => {
      for (let task = tasks.shift(); task; task = tasks.shift()) {
        if (performance.now() > stop) return
        await run(task)
      }
    }),
  )
  console.error(`Seed ${options.seed}:`, Object.fromEntries(counts))
  process.exitCode = seen.size ? 1 : 0
}
