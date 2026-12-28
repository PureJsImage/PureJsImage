import { resolve } from 'node:path'
import { commandArguments, onceEach } from '../../cli/arguments.ts'
import {
  commandHelp,
  commandList,
  commandOf,
  flagsOf,
  programFirst,
  runsProgram,
} from '../../cli/help.ts'
import { commandName } from '../../collect/name.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { inputArgument, inspectCommand, isHttpInput } from '../../inspect/cli.ts'
import { fileInfo } from '../../inspect/node-input.ts'
import { measurementBuild } from './build-id.generated.ts'
import type { MeasurementSession } from './index.ts'
import { measurementJson, measurementKeys } from './request.ts'
import { resolveMeasurementLimits, savedLimits } from './source.ts'

const string = { type: 'string' } as const
const flags = {
  registered: { type: 'boolean' },
  spc: string,
  ipr: string,
  'ipr-sha256': string,
  jkf: string,
  image: string,
  reader: string,
  dataset: string,
  page: string,
  input: string,
  request: string,
  example: { type: 'boolean' },
  plan: string,
  limits: string,
  output: string,
  bundle: string,
  mode: string,
  verbose: { type: 'boolean' },
  'embed-subset': { type: 'boolean' },
} as const

function required(value: string | undefined, name: string) {
  if (!value) throw invalidInput(`Missing --${name}`)
  return value
}

export async function command(args: string[], signal: AbortSignal) {
  const [first, ...rest] = args
  if (args.length === 1 && (first === '--version' || first === '-v'))
    return measurementBuild.packageVersion
  if (args.length === 1 && (first === '--help' || first === '-h')) return commandList()
  const action = commandOf(first)
  if (rest.length === 1 && (rest[0] === '--help' || rest[0] === '-h')) return commandHelp(action)
  if (action === 'copies') {
    const { copiesCommand } = await import('../../copies/cli.ts')
    const { notes, ...report } = await copiesCommand(rest, signal)
    const asFlag = (note: string) =>
      note.replace('maxChecks', '--max-checks').replace('maxEntriesPerFile', '--max-entries')
    return { schemaVersion: 1, ...report, notes: notes.map(asFlag) }
  }
  if (action === 'scan')
    return (await import('../../inspect/scan-cli.ts')).scanCommand(rest, signal)
  if (action === 'locate') {
    const { locateCommand } = await import('../../locate/cli.ts')
    return locateCommand(rest, signal).catch(async (error: unknown) => {
      throw (await import('../../cli/pdf.ts')).savedFirst(error, rest)
    })
  }
  if (action === 'compare')
    return (await import('../../blocks/compare/cli.ts')).compareCommand(rest, signal)
  if (action === 'convert')
    return (await import('../../convert/cli.ts')).convertCommand(rest, signal)
  if (action === 'preview' || action === 'extract')
    return (await import('../../inspect/action-cli.ts')).selectionCommand(action, rest, signal)
  if (action === 'text') return (await import('../../cli/pdf.ts')).textCommand(rest, signal)
  if (action === 'view') return (await import('../../view/cli.ts')).viewCommand(rest, signal)
  if (action === 'cite') return (await import('../../cli/cite.ts')).citeCommand(rest, signal)
  if (action === 'tables') return (await import('../../cli/tables.ts')).tablesCommand(rest, signal)
  if (action === commandName)
    return (await import('../../cli/collect.ts')).collectFiles(rest, signal)
  if (action === 'look') return (await import('../../blocks/cli/look.ts')).lookCommand(rest, signal)
  if (action === 'setup') return (await import('../../cli/setup.ts')).setupCommand(rest)
  if (action === 'blocks') return (await import('../../blocks/cli/blocks.ts')).blocksCommand(rest)
  if (action === 'run' && rest[0]?.trimStart().startsWith('{'))
    return (await import('./inline.ts')).inlineTable(rest, signal)
  if (action === 'run' && runsProgram(rest))
    return (await import('../../blocks/cli/run.ts')).runCommand(rest, signal)
  const known = flagsOf(action).filter((name) => Object.hasOwn(flags, name))
  const { values, positionals, tokens } = commandArguments(action, rest, flags, known)
  if (positionals.length > (action === 'inspect' ? 1 : 0))
    throw invalidInput(
      action === 'run'
        ? programFirst
        : `Unexpected "${positionals.at(-1)}". Use purejsimage ${action} --help.`,
    )
  onceEach(tokens)
  const measurementReader =
    values.reader &&
    ['wdf', 'bcf', 'envi', 'sentinel2', 'edax', 'mla-xpoints', 'tofwerk'].includes(values.reader)
  if (
    action === 'inspect' &&
    (!measurementReader ||
      positionals.length === 1 ||
      values.page !== undefined ||
      values.dataset !== undefined ||
      isHttpInput(values.input ?? ''))
  ) {
    const accepted = new Set(['input', 'reader', 'limits', 'dataset', 'page'])
    for (const token of tokens) {
      if (token.kind === 'option' && !accepted.has(token.name))
        throw invalidInput(`Remove --${token.name}. Use purejsimage inspect --help for the flags.`)
    }
    return inspectCommand(inputArgument(positionals[0], values.input), values, signal)
  }
  const { isRegisteredMeasurement, verifyRegisteredMeasurement } = await import(
    '../registered/bundle.ts'
  )
  const { openMeasurementBundle, parseMeasurementJson } = await import('./bundle.ts')
  const { readJobJson } = await import('./directory.ts')
  const { createMeasurementBundle, measurementCosts, verifyMeasurement } = await import(
    './index.ts'
  )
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
    run: registered
      ? ['plan', 'output', 'embed-subset']
      : ['plan', 'output', 'embed-subset', 'request', 'example'],
    verify: ['mode', 'bundle'],
  }
  for (const key of parameters[action]) allowed.add(key)
  for (const token of tokens) {
    if (token.kind !== 'option') continue
    if (!allowed.has(token.name))
      throw invalidInput(`Remove --${token.name}. Use purejsimage ${action} --help for the flags.`)
  }
  if (action === 'run' && values.output) {
    const info = await fileInfo(resolve(values.output))
    if (info && !info.isDirectory())
      throw invalidInput(`"${values.output}" exists already. Choose a new --output folder.`)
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
  const direct = action === 'run' && values.request !== undefined
  if (direct && (values.plan !== undefined || values['embed-subset']))
    throw invalidInput(
      'Use --request alone for numbers, or save a plan and use --plan with --output.',
    )
  if (values.example && values.output !== undefined)
    throw invalidInput('Remove --example before saving the results.')
  if (values.example && !direct) throw invalidInput('Use --example with --request.')
  const plan =
    action === 'run' && !direct
      ? await readJobJson(required(values.plan, 'plan'), { signal })
      : undefined
  const saved = files ? await openMeasurementBundle(files, { signal }) : undefined
  if (saved?.replayIssue) throw unsupportedOperation(saved.replayIssue)
  const recorded =
    (action === 'run' && !direct) || saved ? savedLimits(saved?.job ?? plan) : undefined
  const limits =
    values.limits === undefined
      ? (recorded ?? resolveMeasurementLimits(undefined))
      : resolveMeasurementLimits(await readJobJson(values.limits, { signal }))
  if (recorded && measurementJson(limits) !== measurementJson(recorded))
    throw invalidInput('Limits differ from the saved job. Plan again to change the budgets.')
  const output = action === 'run' && !direct ? required(values.output, 'output') : undefined
  const text = direct || action === 'plan' ? required(values.request, 'request') : undefined
  const asked =
    text === undefined
      ? undefined
      : text.trimStart().startsWith('{')
        ? parseMeasurementJson(new TextEncoder().encode(text))
        : await readJobJson(text, { signal })
  const places =
    direct && values.reader !== 'sentinel2' ? await import('../../cite/cite.ts') : undefined
  if (places) {
    if (
      !asked ||
      typeof asked !== 'object' ||
      !('schemaVersion' in asked) ||
      asked.schemaVersion !== 1 ||
      !('operation' in asked) ||
      asked.operation !== 'peak-ratio'
    )
      throw invalidInput(
        'Set "schemaVersion":1 and "operation":"peak-ratio". Start with inspect FILE.',
      )
    measurementKeys(
      asked,
      [
        'schemaVersion',
        'operation',
        'datasetId',
        'roi',
        'spectralAxis',
        'unit',
        'peakA',
        'backgroundA',
        'peakB',
        'backgroundB',
        ...places.placeFields,
      ],
      'peak-ratio request',
    )
  }
  if (places?.asksPlaces(asked)) {
    const { placeQuestion } = await import('./places.ts')
    const { readerOf, citeRatios } = await import('../../cite/ratio.ts')
    const { ratioOutput } = await import('../../cite/ratio-output.ts')
    const { nodeHost } = await import('../../cli/node-host.ts')
    const { openFile } = await import('../../cite/host.ts')
    const kind = readerOf(placeQuestion(asked).request.datasetId)
    if (values.reader !== kind) throw invalidInput(`Use --reader ${kind} for this dataset.`)
    const options = { limits, signal }
    const file = await openFile(nodeHost.viewed(path), options)
    const result = await citeRatios(file, asked, options)
    if (values.output) {
      const { mkdir } = await import('node:fs/promises')
      await mkdir(values.output, { mode: 0o700 }).catch(() => {
        throw invalidInput('Choose a new --output directory in a writable folder.')
      })
    }
    return ratioOutput(
      nodeHost,
      result,
      values.output ? `${values.output}/` : undefined,
      signal,
      values.example,
    )
  }
  if (direct && values.output !== undefined)
    throw invalidInput(
      'Use --request alone for a mean. Add above, below or order (highest, lowest or file) for spectra with --output.',
    )
  const session: MeasurementSession = await openMeasurementFile(values.reader, path, {
    limits,
    verbose: values.verbose === true,
    signal,
  })
  try {
    if (action === 'inspect') return session.inspection
    if (action === 'plan' || direct) {
      const { parseQuestion } = await import('./question.ts')
      const request = parseQuestion(asked)
      const job = await session.plan(request, { signal })
      if (!direct) return job
      const { measurementAnswer } = await import('./answer.ts')
      return measurementAnswer(await session.run(job, { signal }), values.example === true)
    }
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
