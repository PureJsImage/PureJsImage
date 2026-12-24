import { nodeHost } from '../cli/node-host.ts'
import { convertWith } from './command.ts'

export const convertCommand = (args: string[], signal: AbortSignal) =>
  convertWith(nodeHost, args, signal)
