import {
  cliReport,
  commandInput,
  planeOptions,
  type SelectionFlags,
  type SourceFlags,
  sourceOptions,
} from './flags.ts'
import { inspectionLimits } from './limits.ts'

export * from './flags.ts'

interface LimitsFlag {
  limits?: string | undefined
}

/** The limits in the file that `--limits` names. */
export async function limitsFrom(path: string | undefined, signal: AbortSignal) {
  if (path === undefined) return
  const { readJobJson } = await import('../analysis/measurements/directory.ts')
  return inspectionLimits(await readJobJson(path, { signal }))
}

export const inspectionOptions = async (values: SourceFlags & LimitsFlag, signal: AbortSignal) =>
  sourceOptions(values, signal, await limitsFrom(values.limits, signal))

export const selectionOptions = async (values: SelectionFlags & LimitsFlag, signal: AbortSignal) =>
  planeOptions(values, signal, await limitsFrom(values.limits, signal))

export async function inspectCommand(
  path: string,
  values: SourceFlags & LimitsFlag,
  signal: AbortSignal,
) {
  const { inspect } = await import('./node.ts')
  const { commands, fileArgument } = await import('./commands.ts')
  const input = commandInput(path)
  const options = await inspectionOptions(values, signal)
  const { isFolder } = await import('../blocks/many/folder.ts')
  if (await isFolder(input)) {
    const { quoted } = await import('./pdf-hint.ts')
    const folder = quoted(fileArgument(path))
    return {
      schemaVersion: 1,
      status: 'open',
      format: 'folder',
      can: [
        {
          name: 'scan',
          about: 'List the files and datasets.',
          command: `npx purejsimage scan ${folder}`,
        },
        {
          name: 'copies',
          about: 'Find matching pictures.',
          command: `npx purejsimage copies ${folder}`,
        },
      ],
    }
  }
  const report = cliReport(await inspect(input, options))
  if (!report.can) return report
  const can = commands(report.can, path)
  // For a long photo path, print it only once.
  if (
    report.format === 'JPEG' &&
    can.length === 2 &&
    Buffer.byteLength(JSON.stringify({ can })) > 300
  )
    can.pop()
  // Long paths repeat in every command. Keep the measurement examples first.
  if (report.reader?.id === 'purejsimage/wdf' && can[0]?.name === 'peak-ratio')
    while (can.length > 2 && JSON.stringify({ ...report, can }).length >= 3500) can.pop()
  return { ...report, can }
}
