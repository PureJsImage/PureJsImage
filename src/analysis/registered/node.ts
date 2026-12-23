import { basename, extname } from 'node:path'
import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { FileSource } from '../../node-source.ts'
import type { MeasurementFiles } from '../measurements/bundle.ts'
import { readJobJson, writeMeasurementDirectory } from '../measurements/directory.ts'
import { measurementJson } from '../measurements/request.ts'
import { resolveMeasurementLimits, savedLimits } from '../measurements/source.ts'
import {
  createRegisteredBundle,
  openRegisteredBundle,
  verifyRegisteredMeasurement,
} from './bundle.ts'
import { openRegisteredMeasurement, type RegisteredOptions } from './session.ts'

export interface RegisteredPaths {
  readonly image?: string
  readonly spc?: string
  readonly ipr?: string
  readonly iprSha256?: string
}
async function file(path: string, options: AbortOptions) {
  return FileSource.open(path, options).catch(() => {
    throwIfAborted(options.signal)
    throw invalidInput('Cannot open a selected measurement file')
  })
}
async function imageReader(path: string) {
  switch (extname(path).toLowerCase()) {
    case '.bmp':
      return (await import('../../scientific/readers/bmp.ts')).bmpReader
    case '.gsf':
      return (await import('../../scientific/readers/gsf.ts')).gsfReader
    case '.svs':
      return (await import('../../scientific/readers/aperio-svs.ts')).aperioSvsReader
    case '.tif':
    case '.tiff':
      return (await import('../../scientific/readers/tiff.ts')).tiffReader
    default:
      throw unsupportedOperation('Use a .bmp, .gsf, .tif, .tiff or .svs image')
  }
}

export async function openRegisteredFiles(
  kind: 'edax' | 'bcf',
  path: string,
  paths: RegisteredPaths = {},
  options: RegisteredOptions = {},
) {
  if (paths.iprSha256 !== undefined && !paths.ipr)
    throw invalidInput('An IPR digest requires the selected IPR')
  return openRegisteredMeasurement(
    {
      kind,
      source: await file(path, options),
      ...(paths.image
        ? {
            image: {
              reader: await imageReader(paths.image),
              source: await file(paths.image, options),
            },
          }
        : {}),
      ...(paths.spc ? { spectrum: await file(paths.spc, options) } : {}),
      ...(paths.ipr
        ? {
            imageParameters: {
              name: basename(paths.ipr),
              ...(paths.iprSha256 === undefined ? {} : { sha256: paths.iprSha256 }),
              source: await file(paths.ipr, options),
            },
          }
        : {}),
    },
    options,
  )
}

export async function inspectInstrument(
  reader: 'mla-xpoints' | 'tofwerk',
  path: string,
  jkf: string | undefined,
  options: AbortOptions,
) {
  const implementation =
    reader === 'tofwerk'
      ? (await import('../../scientific/readers/tofwerk.ts')).tofwerkReader
      : (await import('../../scientific/readers/mla-xpoints.ts')).createMlaXpointsReader(
          jkf ? { jkf: { name: basename(jkf) } } : {},
        )
  const doc = await implementation.open({
    primary: { id: 'source', source: await file(path, options) },
    ...options,
    companions: {
      async resolve() {
        return jkf ? { id: 'jkf', source: await file(jkf, options) } : undefined
      },
    },
  })
  try {
    return {
      schemaVersion: 1,
      reader: doc.reader,
      metadata: doc.metadata,
      datasets: doc.datasets.map(({ id, descriptor }) => ({
        id,
        axes: descriptor.axes,
        sampleType: descriptor.sampleType,
        ...(reader === 'tofwerk' ? { metadata: descriptor.metadata } : {}),
      })),
    }
  } finally {
    await doc.close?.()
  }
}

interface RegisteredArguments {
  readonly reader?: string
  readonly input?: string
  readonly image?: string
  readonly spc?: string
  readonly ipr?: string
  readonly 'ipr-sha256'?: string
  readonly request?: string
  readonly output?: string
  readonly limits?: string
  readonly plan?: string
  readonly 'embed-subset'?: boolean
}
export async function registeredCommand(
  action: 'inspect' | 'plan' | 'run' | 'verify',
  args: RegisteredArguments,
  files: MeasurementFiles | undefined,
  signal: AbortSignal,
) {
  const { reader, input, image, spc, ipr } = args
  if (reader !== 'edax' && reader !== 'bcf')
    throw invalidInput('Choose --reader edax or bcf for a registered measurement')
  if (!input) throw invalidInput('Missing --input')
  if (action === 'plan' && !args.request) throw invalidInput('Missing --request')
  if (action === 'run' && (!args.plan || !args.output))
    throw invalidInput('Supply --plan and --output')
  const saved = files ? await openRegisteredBundle(files, { signal }) : undefined
  const plan =
    action === 'run' && args.plan ? await readJobJson(args.plan, { signal }) : saved?.prepared.job
  const recorded = plan === undefined ? undefined : savedLimits(plan)
  const limits = args.limits
    ? resolveMeasurementLimits(await readJobJson(args.limits, { signal }))
    : (recorded ?? resolveMeasurementLimits(undefined))
  if (recorded && measurementJson(recorded) !== measurementJson(limits))
    throw invalidInput('Limits differ from the saved job')
  const session = await openRegisteredFiles(
    reader,
    input,
    {
      ...(image ? { image } : {}),
      ...(spc ? { spc } : {}),
      ...(ipr ? { ipr } : {}),
      ...(args['ipr-sha256'] === undefined ? {} : { iprSha256: args['ipr-sha256'] }),
    },
    { limits, signal },
  )
  try {
    if (action === 'inspect') return session.inspection
    if (action === 'plan' && args.request)
      return await session.plan(await readJobJson(args.request, { signal }), { signal })
    if (files)
      return await verifyRegisteredMeasurement(files, { mode: 'original', source: session, signal })
    if (!args.output) throw invalidInput('Missing --output')
    const result = await session.run(plan, { signal, embedSubset: args['embed-subset'] === true })
    const bundle = await createRegisteredBundle(result, { signal })
    await writeMeasurementDirectory(args.output, bundle.files, { signal })
    return { ...bundle.summary, observed: result.observed, costs: result.job.costs }
  } finally {
    await session.close()
  }
}
