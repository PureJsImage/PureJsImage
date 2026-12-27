import { collectCommand } from '../collect/command.ts'
import { nodeHost } from './node-host.ts'

export const collectFiles = (args: string[], signal: AbortSignal) =>
  collectCommand(nodeHost, args, signal)
