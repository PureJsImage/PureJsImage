import { nodeHost } from '../cli/node-host.ts'
import { viewWith } from './command.ts'

export const viewCommand = (args: string[], signal: AbortSignal) => viewWith(nodeHost, args, signal)
