import { encodeFits } from '../../../src/scientific/writers/fits.ts'
import { runStack, type StackReply, type StackRequest } from './sky-stack-compute.ts'

let output: Awaited<ReturnType<typeof runStack>>['output'] | undefined
const send = (reply: StackReply, transfer: ArrayBuffer[] = []) =>
  self.postMessage(reply, { transfer })
export async function receive(request: StackRequest | 'save'): Promise<void> {
  try {
    if (request === 'save') {
      if (!output) throw new Error('No stack available.')
      const file = await encodeFits(output)
      send({ kind: 'file', file }, [file.buffer])
      return
    }
    const { result, output: product } = await runStack(request, (message) =>
      send({ kind: 'progress', message }),
    )
    output = product
    send({ kind: 'result', result }, [
      result.rgba.buffer,
      result.rejected.buffer,
      ...result.exposures.map((frame) => frame.rgba.buffer),
    ])
  } catch (error) {
    send({
      kind: 'error',
      message: error instanceof Error ? error.message : 'Unable to combine the exposures.',
    })
  }
}
