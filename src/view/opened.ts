import type { ProgramStep } from '../blocks/check.ts'
import type { Answer, Wanted } from '../blocks/session.ts'
import { answerFrom } from './answers.ts'
import { type FileInput, OpenFile } from './open-file.ts'
import { checkTrace, type StepReport, type TraceOptions, traceOf } from './trace.ts'
import { type ImageView, type ViewOptions, viewOf } from './view.ts'

/**
 * One opened image that stays open until `close`. All chains from one opening share the file and
 * the work that it keeps. The file is opened again when the first result is asked for.
 */
export class Opened {
  readonly #input: FileInput
  readonly #keep: number
  #file: Promise<OpenFile> | undefined
  #last: Promise<unknown> = Promise.resolve()

  /** `keep` is how many bytes of finished work stay between calls. */
  constructor(input: FileInput, keep: number) {
    this.#input = input
    this.#keep = keep
  }

  #open() {
    if (!this.#file) {
      const file = OpenFile.open(this.#input, this.#keep)
      this.#file = file
      // A file that was not there can be there the next time.
      file.catch(() => {
        if (this.#file === file) this.#file = undefined
      })
    }
    return this.#file
  }

  /** One result after the other, so that each can use the whole memory. */
  async answer(wanted: Wanted): Promise<Answer> {
    const answer = this.#last.then(async () => {
      wanted.signal?.throwIfAborted()
      const [result] = await answerFrom(await this.#open(), [wanted])
      if (result?.status === 'fulfilled') return result.value
      throw result?.reason
    })
    this.#last = answer.catch(() => {})
    return answer
  }

  async view(steps: readonly ProgramStep[], options?: ViewOptions): Promise<ImageView> {
    return viewOf(await this.#open(), steps, options)
  }

  async *trace(
    steps: readonly ProgramStep[],
    options: TraceOptions = {},
  ): AsyncGenerator<StepReport> {
    checkTrace(options)
    yield* traceOf(await this.#open(), steps, options)
  }

  async close(): Promise<void> {
    const file = await this.#file?.catch(() => undefined)
    await file?.close()
  }
}
