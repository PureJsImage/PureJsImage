import { citeWithFlags } from '../cite/command.ts'
import { nodeHost } from './node-host.ts'

export const citeCommand = (args: string[], signal: AbortSignal) =>
  citeWithFlags(nodeHost, args, signal)
