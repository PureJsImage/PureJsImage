// Compares the FITS table reader and the sky coordinates with Astropy on TESS observations of the
// asteroid (929) Algunde. See TESS-ASTEROID.md. Build the package first.
import { execFileSync } from 'node:child_process'
import { createWriteStream, existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { get } from 'node:https'
import { cpus, loadavg } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { parseArgs } from 'node:util'
import { openZipArchive } from '../../src/archive/zip.ts'
import { FileSource } from '../../src/node-source.ts'
import { comparePositions, tessFields } from './tess-asteroid-read.ts'

const sectors = [72, 92]
const limitPixels = 1e-4
const astropyScript = join(import.meta.dirname, 'make-tess-asteroid.py')
const recordedSource = join(import.meta.dirname, 'tess-asteroid-source.json')
const worker = join(import.meta.dirname, 'tess-asteroid-worker.ts')

type Json = Readonly<Record<string, unknown>>
const record = (value: unknown): Json => {
  if (typeof value !== 'object' || value === null) throw new Error('Expected a JSON object')
  return { ...value }
}
const list = (value: unknown): readonly unknown[] => {
  if (!Array.isArray(value)) throw new Error('Expected a JSON list')
  return value
}
const number = (value: unknown): number => {
  if (typeof value !== 'number') throw new Error('Expected a JSON number')
  return value
}
const parse = (json: string): Json => {
  const value: unknown = JSON.parse(json)
  return record(value)
}
const run = (command: string, options: readonly string[]): Json =>
  parse(execFileSync(command, options, { encoding: 'utf8', maxBuffer: 2 ** 28 }))

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0)
const round = (value: number, digits: number): number => Number(value.toFixed(digits))
const median = (values: readonly number[]): number => {
  const sorted = values.toSorted((a, b) => a - b)
  const low = sorted[(sorted.length - 1) >> 1]
  const high = sorted[sorted.length >> 1]
  if (low === undefined || high === undefined) throw new Error('No measurements')
  return (low + high) / 2
}

const request = async (url: URL): Promise<IncomingMessage> => {
  if (
    url.protocol !== 'https:' ||
    (url.hostname !== 'mast.stsci.edu' && url.hostname !== 'stpubdata.s3.amazonaws.com')
  )
    throw new Error(`MAST sent the download to an unknown address: ${url}`)
  return new Promise((resolve, reject) => {
    get(url, { headers: { 'user-agent': 'fits-benchmark/1.0' } }, resolve).on('error', reject)
  })
}

const download = async (sector: number, path: string): Promise<void> => {
  const url = new URL(
    `https://mast.stsci.edu/tesscut/api/v0.1/moving_target/astrocut?x=15&y=15&units=px&sector=${sector}&obj_id=Algunde&obj_type=smallbody`,
  )
  console.error(`Asking MAST for sector ${sector}. It makes the files now. This takes minutes.`)
  let response = await request(url)
  const location = response.headers.location
  if (response.statusCode === 303 && location !== undefined) {
    response.resume()
    response = await request(new URL(location, url))
  }
  if (response.statusCode !== 200) {
    response.resume()
    throw new Error(`MAST answered ${response.statusCode} for sector ${sector}. Try again later.`)
  }
  const part = `${path}.part`
  await pipeline(response, createWriteStream(part))
  await rename(part, path)
}

/** The FITS files of one sector, from the cache or from MAST. */
const sectorFiles = async (cache: string, sector: number): Promise<readonly string[]> => {
  const folder = join(cache, `sector-${sector}`)
  if (!existsSync(folder)) {
    const zip = join(cache, `tess${sector}.zip`)
    if (!existsSync(zip)) await download(sector, zip)
    const archive = await openZipArchive(await FileSource.open(zip)).catch((cause: unknown) => {
      throw new Error(`${zip} is not a complete ZIP file. Delete it and start again.`, { cause })
    })
    const part = `${folder}.part`
    await rm(part, { recursive: true, force: true })
    await mkdir(part)
    for (const { path } of archive.entries) {
      if (!/^[^/\\]+\.fits$/u.test(path)) throw new Error(`Unexpected file in ${zip}: ${path}`)
      await writeFile(join(part, path), await archive.read(path))
    }
    await rename(part, folder)
  }
  const names = readdirSync(folder).filter((name) => name.endsWith('.fits'))
  return names.sort().map((name) => join(folder, name))
}

/** MAST makes the files for each request, so they can change. That says nothing about the reader. */
const sourceDifferences = (files: readonly Json[]): readonly string[] => {
  const recorded = list(parse(readFileSync(recordedSource, 'utf8')).files).map(record)
  const differences: string[] = []
  for (const before of recorded) {
    const now = files.find((file) => file.name === before.name)
    if (!now) {
      differences.push(`${before.name} is missing.`)
      continue
    }
    if (now.rows !== before.rows)
      differences.push(`${before.name} has ${now.rows} rows. The recorded file has ${before.rows}.`)
    const fields = record(now.fields)
    const fieldsBefore = record(before.fields)
    const changed = tessFields.filter((field) => fields[field] !== fieldsBefore[field])
    if (changed.length > 0)
      differences.push(`${before.name} has other values in ${changed.join(', ')}.`)
    if (now.skyHeader !== before.skyHeader)
      differences.push(`${before.name} has other sky coordinates in the header of HDU 2.`)
  }
  for (const { name } of files)
    if (!recorded.some((before) => before.name === name)) differences.push(`${name} is new.`)
  return differences
}

const positions = (value: Json) => ({
  x: list(value.x).map(number),
  y: list(value.y).map(number),
  cornerX: list(value.cornerX).map(number),
  cornerY: list(value.cornerY).map(number),
})

/** The medians of several reads of one file, and how far they are from Astropy at worst. */
const summarize = (results: readonly Json[], reference: Json, fileBytes: number) => {
  const middle = (key: string) => median(results.map((result) => number(result[key])))
  const compared = results.map((result) =>
    comparePositions(positions(result), positions(reference)),
  )
  const hashes = record(reference.fields)
  const seconds = middle('seconds')
  const bytesRead = middle('sourceBytesRead')
  return {
    differingFields: tessFields.filter((field) =>
      results.some((result) => record(result.fields)[field] !== hashes[field]),
    ),
    maxPixels: Math.max(...compared.map((result) => result.maxPixels)),
    otherCorners: Math.max(...compared.map((result) => result.otherCorners)),
    seconds: round(seconds, 3),
    rowsPerSecond: Math.round(number(reference.rows) / seconds),
    // MB counts the whole file, however much of it the reader asked for.
    megabytesPerSecond: round(fileBytes / 1e6 / seconds, 1),
    bytesRead,
    startRssMiB: round(middle('startRssKiB') / 1024, 1),
    peakRssMiB: round(middle('peakRssKiB') / 1024, 1),
  }
}

const compare = async (cache: string, python: string, runs: number) => {
  await mkdir(cache, { recursive: true })
  const paths: string[] = []
  for (const sector of sectors) paths.push(...(await sectorFiles(cache, sector)))
  const astropy = run(python, ['-I', astropyScript, 'reference', '--runs', String(runs), ...paths])
  const references = list(astropy.files).map(record)
  const differences = sourceDifferences(references)

  const load = round(loadavg()[0] ?? 0, 1)
  const files = await Promise.all(
    paths.map(async (path, index) => ({
      path,
      bytes: (await stat(path)).size,
      reference: record(references[index]),
    })),
  )
  const largest = files.reduce((a, b) => (b.bytes > a.bytes ? b : a))
  const tests = [
    ...files.map((file) => ({ file, input: 'readFile', results: [] as Json[] })),
    // The largest file also from the disk, without holding all of it in memory.
    { file: largest, input: 'openAsBlob', results: [] as Json[] },
    { file: largest, input: 'FileSource', results: [] as Json[] },
  ]
  // Take turns, so that other work on the machine affects all of them. Every run is checked.
  for (let i = 0; i < runs; i++)
    for (const { file, input, results } of tests)
      results.push(run(process.execPath, [worker, input, file.path]))

  const reads = tests.map(({ file, input, results }) => {
    const { x, y, cornerX, cornerY, seconds, ...facts } = file.reference
    const astropySeconds = round(number(seconds), 3)
    return {
      input,
      file: { ...facts, rows: number(facts.rows), bytes: file.bytes, astropySeconds },
      ...summarize(results, file.reference, file.bytes),
    }
  })
  const whole = reads.filter((read) => read.input === 'readFile')
  const rows = sum(whole.map((read) => read.file.rows))
  const seconds = sum(whole.map((read) => read.seconds))
  return {
    agreesWithAstropy: reads.every(
      (read) =>
        read.differingFields.length === 0 &&
        read.maxPixels < limitPixels &&
        read.otherCorners === 0,
    ),
    rows,
    maxPixels: Math.max(...reads.map((read) => read.maxPixels)),
    limitPixels,
    otherCorners: sum(whole.map((read) => read.otherCorners)),
    sameSourceAsRecorded: differences.length === 0,
    sourceDifferences: differences,
    // Sums of the medians for whole files in memory.
    seconds: round(seconds, 3),
    rowsPerSecond: Math.round(rows / seconds),
    megabytesPerSecond: round(sum(whole.map((read) => read.file.bytes)) / 1e6 / seconds, 1),
    astropySeconds: round(sum(whole.map((read) => read.file.astropySeconds)), 3),
    runs,
    machine: { node: process.version, cpu: cpus()[0]?.model, threads: cpus().length, load },
    astropy: astropy.software,
    reads,
  }
}

const { values } = parseArgs({
  options: {
    cache: { type: 'string', default: 'benchmark/.tmp/tess-asteroid' },
    python: { type: 'string', default: 'python3' },
    runs: { type: 'string', default: '5' },
    output: { type: 'string' },
  },
})
const runs = Number(values.runs)
if (!Number.isSafeInteger(runs) || runs < 1) throw new Error('--runs takes a positive number')
const result = await compare(values.cache, values.python, runs)
const json = `${JSON.stringify(result, null, 2)}\n`
if (values.output === undefined) process.stdout.write(json)
else await writeFile(values.output, json)
if (!result.sameSourceAsRecorded)
  console.error(
    [
      'The files from MAST differ from the recorded ones:',
      ...result.sourceDifferences,
      'This is a change in the data. It is not an error of PureJsImage.',
      'The comparison with Astropy used these new files.',
    ].join('\n'),
  )
if (result.agreesWithAstropy)
  console.error(
    `PureJsImage and Astropy agree on ${result.rows} rows. The largest distance is ${result.maxPixels} pixels.`,
  )
else {
  console.error('PureJsImage and Astropy differ. See differingFields, maxPixels and otherCorners.')
  process.exitCode = 1
}
