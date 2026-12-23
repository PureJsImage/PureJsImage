// Playwright does not start fixtures for a statically skipped spec. Record the
// declaration so an optional live test alone cannot schedule a browser job.
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter'

export default class Skipped implements Reporter {
  onTestEnd(test: TestCase, result: TestResult) {
    const dir = process.env.PJI_RECORD
    const browser = test.parent.project()?.name
    if (!dir || !browser || result.status !== 'skipped' || test.expectedStatus !== 'skipped') return
    const file = relative(process.cwd(), test.location.file)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, `${randomUUID()}.json`),
      JSON.stringify({ test: `${browser}:${file}`, reads: [file], ms: 1 }),
    )
  }
}
