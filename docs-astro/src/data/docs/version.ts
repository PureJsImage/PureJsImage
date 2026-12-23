import packageJson from '../../../../package.json' with { type: 'json' }
import previous from './previous-versions.json' with { type: 'json' }

// The website describes the release in package.json. It deploys after npm has that version.
export const docsVersion = packageJson.version
export const versionPath = `/docs/v/${docsVersion}/`

/** The saved references of older releases and the SHA-256 of each file, oldest first. */
export const previousVersions: Readonly<Record<string, Readonly<Record<string, string>>>> = previous
export const previousVersion = Object.keys(previous).at(-1) ?? docsVersion
