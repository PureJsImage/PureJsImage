// `window.playground`: the page for agents and scripts. It does what a person can do here.
import type { BlockDescription } from 'purejsimage/blocks'
import { parseShared, type Shared } from './link.ts'
import type { Saved } from './protocol.ts'

export interface Report {
  readonly status: 'no file' | 'running' | 'ready'
  readonly file?: string
  readonly program: Saved
  /** The program with every number that was found. */
  readonly filled?: Saved
  readonly exact?: boolean
  readonly text?: string
  readonly table?: unknown
  readonly error?: string
}

export interface Page {
  blocks(): readonly BlockDescription[]
  samples(): readonly { readonly id: string; readonly title: string }[]
  run(shared: Shared): Promise<Report>
  report(): Report
  link(): Promise<string>
}

export interface Agent {
  /** The blocks with their parameters, the samples, and how to start. */
  describe(): object
  /** Run a program on the open file, or on a sample that `sample` names. It waits for the result. */
  run(program: unknown): Promise<Report>
  report(): Report
  link(): Promise<string>
}

declare global {
  interface Window {
    playground?: Agent
  }
}

export function offerAgent(page: Page) {
  window.playground = {
    describe: () => ({
      use: 'await playground.run({ sample: "galaxy", steps: [{ gray: {} }] })',
      program: 'A list of steps. Each step names one block. "name" lets a later step refer to it.',
      samples: page.samples(),
      blocks: page.blocks(),
    }),
    // The same checks as for a link.
    run: async (program) =>
      page.run(parseShared(typeof program === 'string' ? program : JSON.stringify(program))),
    report: page.report,
    link: page.link,
  }
}
