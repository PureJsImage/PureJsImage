import type { Pass, Plan } from '../engine/plan.ts'
import type { Cost } from './session.ts'
import { count } from './shared/words.ts'

/** Outputs that are made together. */
export interface PlannedRun {
  readonly outputs: readonly string[]
  /** What each pass over the image makes. */
  readonly passes: readonly (readonly string[])[]
  /** How often the file is decoded from the top. Omitted when its reader does not say how it is stored. */
  readonly decoderStarts?: number
  /** Stored tiles, strips or rows of blocks that are decoded. */
  readonly storedTiles?: number
  /** Pixels that are calculated a second time because memory is short. */
  readonly repeatedPixels: number
  /** The most memory in use at one time, for tiles, work in progress and results. */
  readonly workingBytes: number
}

export interface ProgramPlan {
  readonly runs: readonly PlannedRun[]
  /** Why an output cannot be made, by its name. */
  readonly refused: Readonly<Record<string, string>>
  /** The same as plain text. */
  readonly report: string
}

const mib = (bytes: number) => `${Math.max(1, Math.ceil(bytes / 2 ** 20))} MiB`

const madeBy = ({ scans, derived }: Pass) => [
  ...new Set([...scans, ...derived].map(({ name }) => name).filter((name) => name !== 'request')),
]

function runOf({ passes, work, repeated, peakBytes }: Plan, outputs: string[], known: boolean) {
  const stored = Object.values(work.stored)
  const total = (name: 'tiles' | 'starts') => stored.reduce((sum, item) => sum + item[name], 0)
  return {
    outputs,
    passes: passes.filter(({ scans }) => scans.length).map(madeBy),
    ...(known ? { decoderStarts: total('starts'), storedTiles: total('tiles') } : {}),
    repeatedPixels: repeated,
    workingBytes: peakBytes,
  }
}

function textOf(run: PlannedRun, several: boolean) {
  const { outputs, passes, decoderStarts, storedTiles, repeatedPixels, workingBytes } = run
  // Every plane of a stack is a pass of its own.
  const same: { first: number; last: number; text: string }[] = []
  for (const [i, names] of passes.entries()) {
    const text = names.join(', ')
    const before = same.at(-1)
    if (before?.text === text) before.last = i + 1
    else same.push({ first: i + 1, last: i + 1, text })
  }
  return [
    ...(several ? [`For ${outputs.join(', ')}:`] : []),
    ...same.map(({ first, last, text }) =>
      first === last ? `Pass ${first}: ${text}` : `Pass ${first} to ${last}: ${text}`,
    ),
    [
      decoderStarts === undefined
        ? 'Decoding is not known, because the reader does not say how the file is stored.'
        : `Decoder starts: ${decoderStarts}. Stored tiles: ${count(storedTiles ?? 0)}.`,
      ...(repeatedPixels
        ? [`Repeated work: ${count(repeatedPixels)} pixels, because memory is short.`]
        : []),
      `Working memory: ${mib(workingBytes)}.`,
    ].join(' '),
  ]
}

/** What `explain()` gives. */
export function planOf(
  names: readonly string[],
  {
    answers,
    cost,
  }: { readonly answers: readonly PromiseSettledResult<unknown>[]; readonly cost: Cost },
): ProgramPlan {
  const runs = cost.runs.map(({ plan, requests }) =>
    runOf(
      plan,
      requests.map((i) => names[i] ?? ''),
      cost.decoded !== undefined,
    ),
  )
  const refused: Record<string, string> = {}
  names.forEach((name, i) => {
    const answer = answers[i]
    if (answer?.status !== 'rejected') return
    const { reason } = answer
    refused[name] = reason instanceof Error ? reason.message : String(reason)
  })
  return {
    runs,
    refused,
    report: [
      ...runs.flatMap((run) => textOf(run, runs.length > 1)),
      ...Object.entries(refused).map(([name, text]) => `Refused ${name}: ${text}`),
    ].join('\n'),
  }
}
