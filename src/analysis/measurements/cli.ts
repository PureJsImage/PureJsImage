#!/usr/bin/env node
import { basename } from 'node:path'
import { answered, refused } from '../../cli/answer.ts'
import { command } from './command.ts'

const args = process.argv.slice(2)
const cancellation = new AbortController()
const stop = () => cancellation.abort()
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
try {
  const answer = await command(args, cancellation.signal)
  const { stdout, exitCode } = answered(answer, args, basename)
  if (stdout) process.stdout.write(stdout)
  if (exitCode) process.exitCode = exitCode
} catch (error) {
  const { aborted } = cancellation.signal
  const unknown = 'Cannot read or write the requested files'
  const { stderr, exitCode } = refused(error, args, basename, aborted, unknown)
  process.stderr.write(stderr)
  process.exitCode = exitCode
} finally {
  process.off('SIGINT', stop)
  process.off('SIGTERM', stop)
}
