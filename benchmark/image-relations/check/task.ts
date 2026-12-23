import type { Answer } from './score.ts'

export interface Result {
  readonly answers: readonly Answer[]
  /** SHA-256 of the pictures that were made, so that a run can say whether it asked the same. */
  readonly digest: string
}
/** Work for one process. Tasks do not depend on each other. */
export interface Task {
  /** The part, a slash and a name. */
  readonly id: string
  /** Seconds, about. Long tasks start first. */
  readonly cost: number
  readonly run: () => Promise<Result>
}
