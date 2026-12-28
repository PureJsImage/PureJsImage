import { describe, expect, it } from 'vitest'
import packageJson from '../package.json' with { type: 'json' }
import { isPlan, readProse, releasedText, waitingLines } from '../scripts/release-wording.ts'

describe('text about work that is not on npm', () => {
  it('is true again after release:prepare', () => {
    const [major, minor] = packageJson.version.split('.')
    const next = `${major}.${Number(minor) + 1}.0`
    const left = [...readProse()].flatMap(([path, text]) =>
      isPlan(path)
        ? []
        : waitingLines(releasedText(text, packageJson.version, next)).map(
            (line) => `${path}:${line}`,
          ),
    )
    // Write "a version after X.Y.Z" in a guide. On the website read the `unreleased` flag.
    expect(left).toEqual([])
  })

  it('also changes the version in a guide with plans', () => {
    const guide = 'docs/inspect-preview-scan.md'
    expect(isPlan(guide)).toBe(true)
    expect(readProse().get(guide)).toMatch(/^Run `npx purejsimage inspect FILE`/mu)
  })

  it.each([
    'npm 0.29.0 does not have these calls.',
    'Not on npm yet: find a picture',
    'The unreleased functions find a picture.',
    'Finding comes with the next version.',
    'See what changed (unreleased)',
    '<strong>Unreleased.</strong>',
    "label: 'Find pictures (unreleased)',",
    'This needs a version after 0.28.0.',
  ])('would report %s', (line) => {
    expect(waitingLines(releasedText(line, '0.29.0', '0.30.0'))).toHaveLength(1)
  })

  it('names the new version', () => {
    const text = 'This needs a version after 0.29.0.\n    unreleased: true,\n    name: 1,\n'
    expect(releasedText(text, '0.29.0', '0.30.0')).toBe(
      'This needs version 0.30.0 or newer.\n    name: 1,\n',
    )
  })
})
