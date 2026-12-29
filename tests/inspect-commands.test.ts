import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { answered, refused } from '../src/cli/answer.ts'
import { ImageError } from '../src/errors.ts'
import { recordValue } from '../src/scientific/dataset.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { uncalibratedBcf } from './helpers/bcf.ts'
import { sheet } from './helpers/cite.ts'

// Load the CLI the way Node does. Transforming every lazy reader through Vite takes 11 seconds.
const load = createRequire(import.meta.url)
const { command }: typeof import('../src/analysis/measurements/command.ts') = load(
  '../src/analysis/measurements/command.ts',
)
const { inspect }: typeof import('../src/inspect/node.ts') = load('../src/inspect/node.ts')
const root = process.cwd()
const signal = new AbortController().signal
async function cli(...args: string[]) {
  const { stdout, exitCode } = answered(await command(args, signal), args, basename)
  expect(exitCode, stdout).toBe(0)
  return recordValue(JSON.parse(stdout), 'result')
}

// Use a real shell for the quoting and reuse the CLI in this process for all the commands.
function argumentsOf(entries: readonly unknown[]) {
  const lines = entries.map((entry) => {
    const { command } = recordValue(entry, 'operation')
    if (typeof command !== 'string') throw new Error('Missing command')
    return command
  })
  const split = execFileSync(
    'sh',
    [
      '-c',
      `npx() { [ "$1" = purejsimage ] || exit 1; shift; printf '%s\\0' "$@"; printf '\\0'; }\n${lines.join('\n')}`,
    ],
    {
      encoding: 'utf8',
    },
  )
  const calls = split.split('\0\0').slice(0, -1)
  expect(calls).toHaveLength(entries.length)
  return calls.map((call) => call.split('\0'))
}

it('reports limit details without exposing the cause in command JSON', () => {
  const cause = new Error('private path')
  const details = {
    stage: 'plan',
    limit: 'maxManagedBytes',
    unit: 'bytes',
    allowed: 2,
    required: 3,
    bytesWritten: 0,
  } as const
  const error = new ImageError('LIMIT_EXCEEDED', 'Needs 3 bytes.', { cause, details })
  expect(error.cause).toBe(cause)
  expect(error.details).toBe(details)
  const report = (error: ImageError) => JSON.parse(refused(error, [], basename, false, '').stderr)
  expect(report(error)).toEqual({
    schemaVersion: 1,
    error: { code: error.code, message: error.message, details },
  })
  expect(report(new ImageError('INVALID_INPUT', 'Empty.')).error).toEqual({
    code: 'INVALID_INPUT',
    message: 'Empty.',
  })
})

const plane = 'view statistics point extract'
const bcf = 'scientific-containers/bcf-map.bcf'
const wood = 'docs-astro/public/measurements/v1/wood.wdf'
const cases = [
  ['JPEG', 'geo/synthetic-rmf-tile.jpg', 'view statistics'],
  ['animation', 'apng/valid/2frame_simple.png', 'view statistics'],
  ['layers', 'psd/layer-name-emoji.psd', 'view statistics'],
  ['PDF', 'report.pdf', 'view text tables cite'],
  ['Raman', 'scientific-containers/raman.wdf', `peak-ratio cite ${plane}`],
  ['channels', 'scientific-containers/imagej.tif', 'view statistics project point extract'],
  ['EDS', bcf, `peak-ratio cite ${plane}`],
  ['ENVI', 'measurement-envi/signal.hdr', `peak-ratio cite ${plane}`],
  ['GeoTIFF', 'cog/classic-packbits-gray.tif', plane],
  ['heights', "-it's $(false).gsf", plane],
  ['datasets', 'datasets/sizes.tif', plane],
  ['folder', 'measurement-envi', 'scan copies'],
] as const

it.each(cases)('runs every suggested %s command', async (family, source, names) => {
  const folder = await mkdtemp(join(tmpdir(), 'inspect-commands-'))
  try {
    process.chdir(folder)
    let file = resolve(root, 'tests/fixtures', source)
    if (family === 'heights') {
      file = source
      await writeFile(
        file,
        encodeGsf({ width: 2, height: 2, values: [1, 3, 4, 8], valueUnit: 'm' }),
      )
    }
    if (family === 'PDF') {
      file = source
      await writeFile(file, sheet([['The sample', 300, 600]]))
    }
    if (family === 'Raman') {
      file = 'sample.wdf'
      await writeFile(file, await readFile(resolve(root, 'tests/fixtures', source)))
    }
    if (family === 'JPEG') {
      file = 'image.jpg'
      await writeFile(file, await readFile(resolve(root, 'tests/fixtures', source)))
    }
    const report = await cli('inspect', ...(file.startsWith('-') ? ['--'] : []), file)
    const { can, ...before } = report
    if (!Array.isArray(can)) throw new Error('Missing can')
    expect(can.map((e) => recordValue(e, 'operation').name)).toEqual(names.split(' '))
    expect(can.length).toBeLessThanOrEqual(6)
    if (family === 'Raman') {
      expect(JSON.stringify(report).length).toBeLessThan(3700)
      expect(can[1]).toMatchObject({
        about: expect.stringMatching(/highest.*take.*spectrum.*saturation.*CSV/u),
      })
    }
    if (family === 'layers')
      expect(can[0]).toMatchObject({
        about: 'Show layer 0.',
        command: expect.stringContaining('--dataset 2'),
      })
    if (family === 'JPEG')
      expect(
        Buffer.byteLength(JSON.stringify(report)) - Buffer.byteLength(JSON.stringify(before)),
      ).toBeLessThanOrEqual(300)
    for (const [index, args] of argumentsOf(can).entries()) {
      const { name } = recordValue(can[index], 'operation')
      // These two print text for people.
      const plain = name === 'text' || name === 'tables'
      const result = await cli(...args, ...(plain ? ['--json'] : []))
      expect(Object.keys(result).length).toBeGreaterThan(1)
      if (name === 'statistics') expect(result).toMatchObject({ rowCount: 1 })
      if (name === 'project') expect(result.rows).toMatchObject([{ mean: 42.5 }])
      if (name === 'cite' && family === 'PDF') {
        // The upper half of a US Letter page in the same pixels as view.
        expect(args).toContain('0,0,952,616')
        expect(result.found).toBe('yes')
      }
      if (name === 'peak-ratio' || (name === 'cite' && family !== 'PDF'))
        expect(result).toMatchObject({
          example: true,
          warnings: expect.arrayContaining([expect.stringContaining('Example only')]),
        })
      if (family === 'heights' && name === 'point') expect(result.value).toBe(8)
    }
  } finally {
    process.chdir(root)
    await rm(folder, { recursive: true, force: true })
  }
})

it('says when a measurement lacks calibration or a scan needs OCR', async () => {
  const header = await readFile('tests/fixtures/measurement-envi/signal.hdr')
  expect((await inspect(header, { name: 'sample.hdr' })).can).toContainEqual(
    expect.objectContaining({ name: 'peak-ratio', reason: expect.stringContaining('payload') }),
  )
  const bytes = uncalibratedBcf(await readFile(`tests/fixtures/${bcf}`))
  const info = await inspect(bytes, { name: 'private.bcf' })
  expect(info.can).toContainEqual(
    expect.objectContaining({
      name: 'peak-ratio',
      reason: expect.stringContaining('no keV calibration'),
    }),
  )
  expect(JSON.stringify(info.can)).not.toContain('private')
  expect((await inspect('tests/fixtures/pdf/rotated.pdf')).can).toContainEqual(
    expect.objectContaining({ name: 'text', scan: true, options: { page: 1 } }),
  )
})

it('matches an independent calculation over all wood spectra, including the descending axis', async () => {
  const args = ['run', '--reader', 'wdf', '--input', wood, '--request']
  const request = {
    schemaVersion: 1,
    operation: 'peak-ratio',
    datasetId: 'image',
    roi: { x: 0, y: 0, width: 75, height: 56 },
    spectralAxis: 'shift',
    unit: 'cm⁻¹',
    peakA: { nearest: 1093 },
    backgroundA: { from: 988, to: 1016 },
    peakB: { nearest: 1378 },
    backgroundB: { from: 1470, to: 1499 },
  }
  const result = await cli(...args, JSON.stringify(request))
  expect(result.answer).toEqual({
    product: 'ratio',
    mean: expect.closeTo(1.43218547475921, 12),
    valid: 4200,
    invalid: 0,
    unit: '1',
  })
  expect(result.rows).toHaveLength(10)
  const empty = await cli(
    ...args,
    JSON.stringify({
      ...request,
      roi: { x: 0, y: 0, width: 1, height: 1 },
      peakB: { nearest: 1378 },
      backgroundB: { from: 1378, to: 1379 },
    }),
  )
  expect(empty.answer).toMatchObject({ mean: null, valid: 0, invalid: 1 })
  expect(empty.warnings).toContainEqual(expect.stringContaining('No valid positions'))
  await expect(
    cli(...args, JSON.stringify({ ...request, peakA: { nearest: 1600 } })),
  ).rejects.toThrow('outside')
  await expect(cli(...args, JSON.stringify(request), '--plan', 'job.json')).rejects.toThrow(
    '--request alone',
  )
})

it('counts masked positions separately when running a saved NDVI request directly', async () => {
  const result = await cli(
    'run',
    '--reader',
    'sentinel2',
    '--input',
    'tests/fixtures/optical/MTD_MSIL2A.xml',
    '--request',
    'examples/verified-measurements/ndvi.json',
  )
  expect(result.answer).toMatchObject({ valid: 4, invalid: 11, unit: 'ratio' })
})
