import { setFlagsFromString } from 'node:v8'
import { collectCommand } from '../collect/command.ts'
import { nodeHost } from './node-host.ts'

export function collectFiles(args: string[], signal: AbortSignal) {
  // Node.js lets the garbage of a dense page grow to several times what is in use, and does not give
  // that memory back for the rest of the run. Collecting at half as much again took 110 MB less for
  // the largest filing of a test, and a tenth more time.
  setFlagsFromString('--heap-growing-percent=50')
  return collectCommand(nodeHost, args, signal)
}
