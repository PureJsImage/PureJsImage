import { compareCommand } from '../../src/blocks/compare/cli.ts'

/** `purejsimage compare` with two pictures. Folders and PDF files give text. */
export async function comparePair(args: string[], signal: AbortSignal) {
  const answer = await compareCommand(args, signal)
  if (typeof answer === 'string') throw new Error('Pass two pictures.')
  return answer
}
