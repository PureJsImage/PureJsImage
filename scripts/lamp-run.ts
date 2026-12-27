// The commands of /guides/one-table-from-many-reports/ and /guides/read-scanned-pdf/. The script
// lamp-samples.ts keeps what they print, and tests/lamp-guides.test.ts runs them again.
import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'

export const folder = 'docs-astro/public/demo-data/app/lamps'
export const printedFile = 'docs-astro/src/data/lamp-answers.json'

export const commands = {
  evidence: 'evidence reports --job lamps.json --output result',
  check: 'evidence result --check',
  scan: "cite reports/lamp-108.pdf --row 'Full load' --heading Reading --words tesseract --output full-load.png",
  text: 'text reports/lamp-108.pdf --words tesseract',
} as const
export type Printed = Record<keyof typeof commands, string>

/** Someone replaces one report by another one before the check. */
export const replaceReport = (work: string) =>
  copyFile(join(work, 'reports/lamp-101.pdf'), join(work, 'reports/lamp-102.pdf'))

/** What a command prints without what differs from run to run. */
export const steady = (text: string) =>
  text
    .replace(/"seconds": [\d.]+/gu, '"seconds": 0')
    .replace(/purejsimage \d+\.\d+\.\d+/gu, 'purejsimage')
