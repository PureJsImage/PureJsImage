#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { ImageError, invalidInput, unsupportedOperation } from '../../errors.ts'
import { cliMessage, inputArgument, inspectCommand, isHttpInput } from '../../inspect/cli.ts'
import { inspectionLimits } from '../../inspect/limits.ts'
import { measurementBuild } from './build-id.generated.ts'
import type { MeasurementSession } from './index.ts'
import { measurementJson } from './request.ts'
import { resolveMeasurementLimits, savedLimits } from './source.ts'

const sourceFlags = '--reader wdf|bcf|envi|sentinel2 --input FILE [--limits LIMITS.json]'
const registeredFlags =
  '--reader edax|bcf --registered --input FILE [--image FILE] [--spc FILE] [--ipr FILE [--ipr-sha256 DIGEST]]'
const exampleInput = '--reader wdf --input raman.wdf'
const selectionFlags =
  '[--reader ID] [--dataset N] [--level N] [--axes X,Y] [--at AXIS=N] [--channel N] [--frame N] [--limits FILE]'
const usage = {
  convert: {
    commands: [
      'convert INPUT OUTPUT [--format NAME | --accept NAME,NAME] [--width W] [--height H] [--max-pixels N] [--fit inside|cover|contain|fill] [--region X,Y,W,H] [--background #RRGGBB] [--quality Q | --lossless] [--max-bytes N] [--max-base64-bytes N] [--dataset N] [--axes X,Y] [--at AXIS=N] [--kind color] [--stored] [--channel N] [--component N] [--frame N] [--range auto|MIN,MAX] [--palette NAME] [--choose suggested] [--reader ID] [--limits FILE]',
    ],
    examples: [
      'purejsimage convert photo.jpg photo.webp --width 1024 --max-bytes 100000',
      'purejsimage convert screenshot.png small.jpg --max-pixels 1200000 --max-base64-bytes 400000',
    ],
    result:
      'Write one new file and print what it no longer carries. The format comes from the output name. A size limit is never exceeded. When the file holds several images, exit code 2 comes with the choices and a suggested recipe.',
  },
  compare: {
    commands: [`compare BEFORE AFTER [--output NEW.png] ${selectionFlags} [--region X,Y,W,H]`],
    examples: ['purejsimage compare before.png after.png --output difference.png'],
    result:
      'Print the share of pixels that differ, the mean and largest difference, the similarity and up to five changed rectangles. The picture shows BEFORE, AFTER and the difference. Images that differ exit 0. The selection applies to both files.',
  },
  scan: {
    commands: [
      'scan DIRECTORY [--strict] [--limits LIMITS.json]',
      'scan DIRECTORY --output INVENTORY.json [--resume] [--thumbnails] [--contact-sheet OVERVIEW.png] [--width PIXELS] [--point X,Y --like RELATIVE_NAME] [--strict] [--limits LIMITS.json]',
    ],
    examples: [
      'purejsimage scan ./experiment --output inventory.json',
      'purejsimage scan ./experiment --output inventory.json --contact-sheet overview.png --resume',
    ],
    result:
      'Return an inventory or write it outside the input folder and print counts. Mixed results exit 0. Fatal errors exit 1. Use --resume with the original output names.',
  },
  preview: {
    commands: [
      `preview FILE|URL --output NEW.png|NEW.jpg ${selectionFlags} [--region X,Y,W,H] [--width W] [--height H] [--palette NAME] [--range MIN,MAX] [--quality Q] [--contact-sheet [--axis ID] [--count N]]`,
    ],
    examples: [
      'purejsimage preview hela-z.gsf --output surface.png',
      'purejsimage preview square.hdr --channel 35 --output band.png',
      'purejsimage preview stack.ome.tif --contact-sheet --axis z --output planes.png',
    ],
    result:
      'Fit inside 512 by 512 by default. Select axes by zero-based index. Use --input FILE in place of FILE. PNG displays are separate from native samples.',
  },
  extract: {
    commands: [
      `extract FILE|URL --point X,Y ${selectionFlags}`,
      `extract FILE|URL --output NEW.npy [--region X,Y,W,H] ${selectionFlags}`,
    ],
    examples: [
      'purejsimage extract hela-z.gsf --point 144,81',
      'purejsimage extract square.hdr --channel 35 --region 2,3,4,5 --output band.npy',
    ],
    result:
      'Read a zero-based scalar point or write a native NumPy array and .npy.json sidecar. Use --input FILE in place of FILE.',
  },
  inspect: {
    commands: [
      'inspect FILE|URL [--reader ID] [--dataset INDEX] [--limits LIMITS.json]',
      'inspect --input FILE|URL [--reader ID] [--dataset INDEX] [--limits LIMITS.json]',
      `inspect ${sourceFlags} [--verbose]`,
      `inspect ${registeredFlags}`,
      'inspect --reader mla-xpoints --input FILE [--jkf FILE]',
      'inspect --reader tofwerk --input FILE',
    ],
    examples: [
      'purejsimage inspect old-faithful.jpg',
      `purejsimage inspect ${exampleInput} --verbose`,
    ],
    result: 'Check datasets, calibration, raw reads, missing companions and available operations.',
  },
  plan: {
    commands: [
      `plan ${sourceFlags} --request REQUEST.json`,
      `plan ${registeredFlags} --request REQUEST.json`,
    ],
    examples: [
      `purejsimage plan ${exampleInput} --request raman.json > job.json 2> diagnostic.json`,
    ],
    result:
      'On success review the region, channels, read budgets and both identity passes in job.json. On failure read diagnostic.json. The plan file will be empty.',
  },
  run: {
    commands: [
      `run ${sourceFlags} --plan PLAN.json --output NEW_DIRECTORY [--embed-subset]`,
      `run ${registeredFlags} --plan PLAN.json --output NEW_DIRECTORY [--embed-subset]`,
    ],
    examples: [`purejsimage run ${exampleInput} --plan job.json --output result --embed-subset`],
    result: 'Create a new result directory. Add --embed-subset to include selected native samples.',
  },
  verify: {
    commands: [
      'verify --bundle DIRECTORY --mode integrity|subset',
      `verify --bundle DIRECTORY --mode original ${registeredFlags}`,
      `verify --bundle DIRECTORY --mode original ${sourceFlags}`,
    ],
    examples: [
      'purejsimage verify --bundle result --mode integrity',
      'purejsimage verify --bundle result --mode subset',
      `purejsimage verify --bundle result --mode original ${exampleInput}`,
    ],
    result:
      'Check saved files, recompute embedded samples or compare with the original acquisition.',
  },
}

function help(action?: keyof typeof usage) {
  const entries = action ? [usage[action]] : Object.values(usage)
  return {
    schemaVersion: 1,
    commands: entries.flatMap((entry) => entry.commands),
    examples: entries.flatMap((entry) => entry.examples),
    result: action
      ? usage[action].result
      : 'Use purejsimage COMMAND --help for details and purejsimage --version for the version.',
    inputs:
      'Inspect, preview and extract accept HTTP and HTTPS URLs with byte range support. Download companion files and their primary file together for local inspection.',
    readers:
      'Inspect uses automatic detection. Use --reader with --input for a measurement profile. Open an ENVI .hdr beside its data file or Sentinel-2 MTD_MSIL2A.xml with its SAFE companions.',
    limits:
      'Use --limits for a JSON object of positive integers. Run and original replay restore the saved limits. To change them, plan again.',
    defaults: resolveMeasurementLimits(undefined),
    inspectionDefaults: inspectionLimits(undefined),
    output:
      'Read one JSON result on stdout. Errors use JSON on stderr. A comparison that differs returns verified=false on stdout.',
    exitCodes: {
      success: 0,
      errorOrMismatch: 1,
      inspectionNeedsAttention: 2,
      choiceNeeded: 2,
      expectFailed: 3,
      cancelled: 130,
    },
  }
}

const string = { type: 'string' } as const
const flags = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  registered: { type: 'boolean' },
  spc: string,
  ipr: string,
  'ipr-sha256': string,
  jkf: string,
  image: string,
  reader: string,
  dataset: string,
  input: string,
  request: string,
  plan: string,
  limits: string,
  output: string,
  bundle: string,
  mode: string,
  verbose: { type: 'boolean' },
  'embed-subset': { type: 'boolean' },
} as const

function argumentsFor(args: string[]) {
  try {
    return parseArgs({ args, options: flags, allowPositionals: true, tokens: true })
  } catch {
    throw invalidInput('Invalid command-line flags. Use --help.')
  }
}

function required(value: string | undefined, name: string) {
  if (!value) throw invalidInput(`Missing --${name}`)
  return value
}

async function command(args: string[], signal: AbortSignal) {
  const first = args[0]
  if (first === 'scan') {
    if (args.length === 2 && (args[1] === '--help' || args[1] === '-h')) return help(first)
    return (await import('../../inspect/scan-cli.ts')).scanCommand(args.slice(1), signal)
  }
  if (first === 'compare') {
    if (args.length === 2 && (args[1] === '--help' || args[1] === '-h')) return help(first)
    return (await import('../../blocks/compare/cli.ts')).compareCommand(args.slice(1), signal)
  }
  if (first === 'convert') {
    if (args.length === 2 && (args[1] === '--help' || args[1] === '-h')) return help(first)
    return (await import('../../convert/cli.ts')).convertCommand(args.slice(1), signal)
  }
  if (first === 'preview' || first === 'extract') {
    if (args.length === 2 && (args[1] === '--help' || args[1] === '-h')) return help(first)
    return (await import('../../inspect/action-cli.ts')).selectionCommand(
      first,
      args.slice(1),
      signal,
    )
  }
  const { values, positionals, tokens } = argumentsFor(args)
  if (values.version && args.length === 1) return measurementBuild.packageVersion
  if (values.help && args.length === 1) return help()
  const [action] = positionals
  if (
    (positionals.length !== 1 && !(action === 'inspect' && positionals.length === 2)) ||
    (action !== 'inspect' && action !== 'plan' && action !== 'run' && action !== 'verify')
  )
    throw invalidInput(
      'Choose convert, compare, inspect, preview, extract, scan, plan, run or verify. Use --help.',
    )
  if (values.help) {
    if (args.length !== 2) throw invalidInput('Use COMMAND --help without other flags.')
    return help(action)
  }
  const measurementReader =
    values.reader &&
    ['wdf', 'bcf', 'envi', 'sentinel2', 'edax', 'mla-xpoints', 'tofwerk'].includes(values.reader)
  if (
    action === 'inspect' &&
    (!measurementReader ||
      positionals.length === 2 ||
      values.dataset !== undefined ||
      isHttpInput(values.input ?? ''))
  ) {
    const accepted = new Set(['input', 'reader', 'limits', 'dataset'])
    for (const token of tokens) {
      if (token.kind === 'option' && !accepted.delete(token.name))
        throw invalidInput(`Unexpected or duplicate --${token.name}`)
    }
    return inspectCommand(inputArgument(positionals[1], values.input), values, signal)
  }
  const { isRegisteredMeasurement, verifyRegisteredMeasurement } = await import(
    '../registered/bundle.ts'
  )
  const { openMeasurementBundle } = await import('./bundle.ts')
  const { readJobJson } = await import('./directory.ts')
  const { createMeasurementBundle, measurementCosts, parseMeasurementRequest, verifyMeasurement } =
    await import('./index.ts')
  const { openMeasurementFile, readMeasurementDirectory, writeMeasurementDirectory } = await import(
    './node.ts'
  )
  const { verifyOpenedMeasurement } = await import('./verify.ts')
  const mode = values.mode
  if (action === 'verify' && mode !== 'integrity' && mode !== 'subset' && mode !== 'original')
    throw invalidInput('Choose --mode integrity, subset or original')
  const source = action !== 'verify' || mode === 'original'
  const allowed = new Set(source ? ['reader', 'input', 'limits'] : [])
  const registered = values.reader === 'edax' || values.registered || !!values.image
  if (source && registered)
    for (const key of ['registered', 'image', 'spc', 'ipr', 'ipr-sha256']) allowed.add(key)
  if (action === 'inspect' && values.reader === 'mla-xpoints') allowed.add('jkf')
  const parameters = {
    inspect: ['verbose'],
    plan: ['request'],
    run: ['plan', 'output', 'embed-subset'],
    verify: ['mode', 'bundle'],
  }
  for (const key of parameters[action]) allowed.add(key)
  for (const token of tokens) {
    if (token.kind !== 'option') continue
    if (!allowed.delete(token.name)) throw invalidInput(`Unexpected or duplicate --${token.name}`)
  }
  const files =
    action === 'verify'
      ? await readMeasurementDirectory(required(values.bundle, 'bundle'), { signal })
      : undefined
  if (files && (mode === 'integrity' || mode === 'subset'))
    return isRegisteredMeasurement(files)
      ? verifyRegisteredMeasurement(files, { mode, signal })
      : verifyMeasurement(files, { mode, signal })
  if (action === 'inspect' && (values.reader === 'mla-xpoints' || values.reader === 'tofwerk')) {
    if (values.limits || registered)
      throw invalidInput('Use --input for instrument inspection. Only MLA accepts --jkf.')
    return (await import('../registered/node.ts')).inspectInstrument(
      values.reader,
      required(values.input, 'input'),
      values.jkf,
      { signal },
    )
  }
  if (registered || (files && isRegisteredMeasurement(files)))
    return (await import('../registered/node.ts')).registeredCommand(action, values, files, signal)
  if (
    values.reader !== 'wdf' &&
    values.reader !== 'bcf' &&
    values.reader !== 'envi' &&
    values.reader !== 'sentinel2'
  )
    throw invalidInput('Choose --reader wdf, bcf, envi or sentinel2')
  const path = required(values.input, 'input')
  const plan =
    action === 'run' ? await readJobJson(required(values.plan, 'plan'), { signal }) : undefined
  const saved = files ? await openMeasurementBundle(files, { signal }) : undefined
  if (saved?.replayIssue) throw unsupportedOperation(saved.replayIssue)
  const recorded = action === 'run' || saved ? savedLimits(saved?.job ?? plan) : undefined
  const limits =
    values.limits === undefined
      ? (recorded ?? resolveMeasurementLimits(undefined))
      : resolveMeasurementLimits(await readJobJson(values.limits, { signal }))
  if (recorded && measurementJson(limits) !== measurementJson(recorded))
    throw invalidInput('Limits differ from the saved job. Plan again to change the budgets.')
  const request =
    action === 'plan'
      ? parseMeasurementRequest(await readJobJson(required(values.request, 'request'), { signal }))
      : undefined
  const output = action === 'run' ? required(values.output, 'output') : undefined
  const session: MeasurementSession = await openMeasurementFile(values.reader, path, {
    limits,
    verbose: values.verbose === true,
    signal,
  })
  try {
    if (action === 'inspect') return session.inspection
    if (request) return await session.plan(request, { signal })
    if (saved)
      return await verifyOpenedMeasurement(saved, { mode: 'original', source: session, signal })
    if (!output) throw invalidInput('Missing --output')
    const result = await session.run(plan, { embedSubset: values['embed-subset'] === true, signal })
    const bundle = await createMeasurementBundle(result, { signal })
    await writeMeasurementDirectory(output, bundle.files, { signal })
    return {
      ...bundle.summary,
      observed: result.observed,
      costs: measurementCosts(result, bundle.files),
    }
  } finally {
    await session.close()
  }
}

const cancellation = new AbortController()
const stop = () => cancellation.abort()
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
try {
  const result = await command(process.argv.slice(2), cancellation.signal)
  const json =
    typeof result === 'string'
      ? result
      : 'commands' in result
        ? JSON.stringify(result, null, 2)
        : 'entries' in result
          ? JSON.stringify(result)
          : measurementJson(result)
  process.stdout.write(`${json}\n`)
  if (typeof result !== 'string') {
    if ('verified' in result && result.verified === false) process.exitCode = 1
    // A registered measurement may successfully report MISSING_ALIGNMENT.
    if ('status' in result && 'code' in result && result.status !== 'open') process.exitCode = 2
  }
} catch (error) {
  const aborted = cancellation.signal.aborted
  const code: string = aborted ? 'ABORTED' : error instanceof ImageError ? error.code : 'IO_ERROR'
  const message = aborted
    ? 'Measurement cancelled'
    : error instanceof ImageError
      ? cliMessage(error.message)
      : 'Cannot read or write the requested measurement files'
  // Node filesystem exceptions include absolute paths. Do not dump the exception,
  // the command line, a stack or an unbounded user-supplied string.
  process.stderr.write(
    `${JSON.stringify({ schemaVersion: 1, error: { code, message: message.slice(0, 512) } })}\n`,
  )
  // A step that checks a result failed, so no file was written.
  process.exitCode = aborted ? 130 : code === 'EXPECT_FAILED' ? 3 : 1
} finally {
  process.off('SIGINT', stop)
  process.off('SIGTERM', stop)
}
