// Sentences about work that is on main and not on npm. `release:prepare` rewrites them, and
// tests/release-wording.test.ts checks that nothing false is left after that.
import { globSync, readFileSync } from 'node:fs'

/** Notes for contributors. They may also speak about later work, so only their versions change. */
const plans = [
  'developer-adoption',
  'inspect-preview-scan',
  'integration-roadmap',
  'integrations',
  'real-scientific-demos',
  'registered-scientific-measurements',
  'scientific-dicom-roadmap',
  'scientific-measurement-site',
].map((name) => `docs/${name}.md`)
export const isPlan = (path: string): boolean => plans.includes(path)

/** The files that people and agents read about the library, with their text. */
export const readProse = (): Map<string, string> =>
  new Map(
    globSync([
      'README.md',
      'npm/*.md',
      'docs/*.md',
      'docs/codecs/*.md',
      'capabilities/manifest.json',
      'docs-astro/src/**/*.{astro,ts,txt}',
    ])
      .filter((path) => !/release-notes/u.test(path))
      .map((path) => [path, readFileSync(path, 'utf8')]),
  )

/** The text once `version` is on npm. Write "a version after 0.29.0" for work that waits. */
export const releasedText = (text: string, old: string, version: string): string =>
  text
    .replaceAll(`a version after ${old}`, `version ${version} or newer`)
    // The website shows its labels from this flag.
    .replace(/^ +unreleased: true,\n/gmu, '')

const waiting =
  /\bunreleased\b(?! blocks)|not (?:yet )?(?:released|published|on npm)|next (?:version|release)|com(?:e|es|ing) (?:next|soon|with the next)|does not have (?:this|these) call|development build|version after \d/iu
/**
 * Code that chooses its words by the version or the flag, the heading of the changelog, and the
 * build that was measured for the TIFF comparison.
 */
const chosen =
  /\.unreleased\b|\{ ?unreleased (?:\}|&&)|\b(?:un)?released\)? \?|unreleased\?: true|: 'unreleased'|^\s*\? 'Unreleased|\[Unreleased\]|package metadata \d/u

/** The lines that still say that something is not on npm. */
export const waitingLines = (text: string): string[] =>
  text
    .split('\n')
    .flatMap((line, index) =>
      waiting.test(line) && !chosen.test(line)
        ? [`${index + 1}: ${line.trim().slice(0, 160)}`]
        : [],
    )
