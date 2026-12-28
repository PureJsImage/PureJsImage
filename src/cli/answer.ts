import { measurementJson } from '../analysis/measurements/request.ts'
import { ImageError, type ImageErrorDetails } from '../errors.ts'
import { cliMessage, typedPath } from '../inspect/flags.ts'
import { escaped } from './escaped.ts'

type BaseName = (path: string) => string

/** What a command prints when it worked, and its exit code. */
export function answered(answer: object | string, args: readonly string[], basename: BaseName) {
  if (typeof answer === 'string') return { stdout: answer && `${answer}\n`, exitCode: 0 }
  const result =
    'message' in answer && typeof answer.message === 'string'
      ? { ...answer, message: typedPath(answer.message, args, basename) }
      : answer
  const json =
    'commands' in result ||
    'purpose' in result ||
    'picture' in result ||
    'found' in result ||
    'same' in result
      ? JSON.stringify(result, null, 2)
      : 'answer' in result || 'entries' in result || 'report' in result || 'choices' in result
        ? JSON.stringify(result)
        : measurementJson(result)
  let exitCode = 0
  if ('verified' in result && result.verified === false) exitCode = 1
  // A registered measurement may successfully report MISSING_ALIGNMENT.
  if ('status' in result && 'code' in result && result.status !== 'open') exitCode = 2
  if ('exitCode' in result && typeof result.exitCode === 'number') exitCode = result.exitCode
  return { stdout: `${escaped(json)}\n`, exitCode }
}

function conversionMessage(message: string, args: readonly string[], details?: ImageErrorDetails) {
  if (args[0] !== 'convert') return message
  if (details?.limit === 'maxManagedBytes' && details.stage === 'plan') {
    const { required, allowed, bytesWritten } = details
    if (required === undefined && message.includes('explainConvert'))
      return message.replace('Use explainConvert', 'Add --explain')
    const retry =
      bytesWritten === 0 &&
      required !== undefined &&
      allowed !== undefined &&
      required > allowed &&
      Number.isSafeInteger(required)
        ? `For the same output, retry with --max-managed-bytes ${required} if memory permits.`
        : 'No known retry keeps the same output within this budget.'
    return `${message} ${retry}`
  }
  if (
    message.startsWith('Add the required companion') &&
    args.some((arg) => /^--reader(?:=|$)/u.test(arg))
  )
    return 'Run inspect without --reader to check the file type before adding a companion.'
  return message
}

/** One line of JSON for the error output. `unknown` is the message for an error of the system. */
export function refused(
  error: unknown,
  args: readonly string[],
  basename: BaseName,
  aborted: boolean,
  unknown: string,
) {
  const code: string = aborted ? 'ABORTED' : error instanceof ImageError ? error.code : 'IO_ERROR'
  const details = !aborted && error instanceof ImageError ? error.details : undefined
  const message = aborted
    ? 'Command cancelled'
    : error instanceof ImageError
      ? // The message of a step names its parameters, and these are no flags.
        error.name === 'StepError'
        ? error.message
        : typedPath(cliMessage(error.message), args, basename)
      : unknown
  // Node filesystem exceptions include absolute paths. Do not dump the exception,
  // the command line, a stack or an unbounded user-supplied string.
  const json = JSON.stringify({
    schemaVersion: 1,
    error: {
      code,
      message: conversionMessage(message, args, details).slice(0, 4096),
      details,
    },
  })
  // A step that checks a result failed, so no file was written.
  return {
    stderr: `${escaped(json)}\n`,
    exitCode: aborted ? 130 : code === 'EXPECT_FAILED' ? 3 : 1,
  }
}
