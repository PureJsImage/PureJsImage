---
name: release-purejsimage
description: Prepare, verify, publish, and audit PureJsImage releases. Use when changing the package version, promoting CHANGELOG entries, creating a release commit or tag, publishing to npm, creating a GitHub release, or checking that npm, GitHub, and git release artifacts agree.
---

# Release PureJsImage

Use this workflow as a release gate. Keep preparation separate from irreversible publishing, and
report exactly which gate has passed.

## Establish authority and scope

1. Treat version bumps, release commits, tags, pushes, npm publication, and GitHub releases as
   state-changing operations. Perform only the operations Aaron Decker explicitly requested.
2. Never infer a version number or release type from the current changelog. Confirm the intended
   semantic version when it is not explicit.
3. Never request, display, record, or store an npm password, token, recovery code, or one-time
   password. Have Aaron authenticate directly when interactive authentication is required.
4. Inspect `git status`, the current branch, `origin`, existing tags, npm state, and GitHub releases
   before changing anything. Preserve unrelated work; never reset, clean, or silently include it.
5. Release only from `main`. Confirm the candidate commit is the intended commit and is synchronized
   with `origin/main` before tagging or publishing.

## Prepare the release candidate

1. Read `AGENTS.md`, `CONTRIBUTING.md`, `SECURITY.md`, `package.json`, `package-lock.json`, and the
   `[Unreleased]` changelog section.
2. Choose the version only after reviewing user-visible compatibility, API, codec, security, and
   performance changes. Do not overstate unsupported behavior.
3. Check that every change since the last release has an entry under `[Unreleased]`.
4. On a clean branch from `main` run:

   ```sh
   npm run release:prepare -- <version>
   ```

   It dates the changelog, sets the version in `package.json`, the lockfile, `CITATION.cff` and
   `codemeta.json`, saves the reference of the previous release with its checksums, removes the
   `unreleased` labels, turns "a version after <old>" into "version <new> or newer", dates the blog
   post `purejsimage-<major>-<minor>.astro` if there is one, freezes the steps
   for saved programs in `tests/fixtures/saved-programs`, and regenerates the measurement build
   identity, package sizes and documentation. It does not commit or tag.
   It stops before the first change when a line would still call this version unreleased.
   `tests/release-wording.test.ts` checks the same lines in every pull request.
5. Follow what it prints at the end. It tells you when the codecs changed since the TIFF comparison
   was measured.
6. Update documentation when the release changes public APIs, supported formats, limitations,
   performance claims, compatibility, or security guidance.
7. Review the complete candidate diff. Exclude benchmark corpora, local results, secrets, temporary
   files, and unrelated changes unless they are intentional published project artifacts.

Keep the historical bundles in `tests/fixtures/measurement-v1/` unchanged so the new verifier still
checks older producers.

## Where the version lives

`package.json` is the only source. The website, `llms.txt` and the versioned reference read it
through `docs-astro/src/data/docs/version.ts`. Do not write the current version in a page or a guide:
use `docsVersion` for a link that needs it and leave it out otherwise. `tests/docs-reference.test.ts`
rejects a copy. Sentences about history, such as "needs version 0.29.0 or newer", keep their number.

The documentation belongs in the release pull request. The website is not deployed until npm has the
version in `package.json`, so it cannot promise a version that people cannot install yet.

## Validate before publication

Run every mandatory gate from a clean install:

```sh
npm ci
npm run check:full
npm run fuzz:release
npm run build
npm pack ./.tmp/package
```

`npm run build` collects the published files in `.tmp/package`: `dist`, the guides, a short
`package.json` and the licence files. The repository root is marked `private` so that npm refuses to
publish it. Always pack and publish that folder.

`npm run check:full` runs `npm run check` and the slow test tier. Also run
`npm run browser:test:full` when the release changes browser-reachable code; CI runs it on the
release commit in any case.

Run `npm run integrations:check` as well. The published packages in `packages/` accept every core
version before 1.0, so a breaking change reaches them on the day of the release. If it fails, fix
core. See `docs/integrations.md`. `npm run release:status` says which of them need a
release of their own. Most releases of the core need none.

Also:

1. Treat the deterministic release fuzz campaign as mandatory. Before running it, resolve any
   existing `artifacts/fuzz-crashes` reproducers so the output directory represents this candidate.
   The campaign runs 512 seeded bit flips against one committed benchmark input for every registered
   codec. Record its seed and case count.
2. If the campaign writes a raw-exception reproducer under `artifacts/fuzz-crashes`, stop the
   release. Minimize and deduplicate the input, add its exact bytes to `tests/fuzz-regressions`, fix
   the error normalization, and rerun both `npm run check:full` and `npm run fuzz:release`.
3. Run the narrowest relevant fixture verifiers and benchmarks for codec, fixture, or performance
   changes. Validate output correctness before accepting timing results.
4. Confirm `package.json` has no `dependencies`, `optionalDependencies`, or bundled runtime
   dependencies. Development-only test and benchmark tools must not enter the published graph.
5. Inspect the packed file list. Confirm it contains only intended package files and excludes source
   corpora, credentials, local output, tests, and development configuration.
6. Pack the actual tarball and install it into a temporary consumer project. Smoke-test the root
   import and every changed public or codec entrypoint on the minimum supported Node.js version.
7. Record the version, candidate commit, validation commands, relevant benchmark environment, and
   tarball integrity. A failed or skipped required gate means the candidate is not ready.

## Commit, tag, and publish

Proceed through each state change only when it was explicitly authorized:

1. Create one focused release commit with the prepared version and changelog.
2. Push the release commit and wait for all required GitHub checks to pass on that exact commit.
3. Create an annotated `v<version>` tag that points to the verified release commit, then push that
   exact tag. Sign it when the maintainer's signing setup is available; never claim an unsigned tag
   is signed.
4. Aaron starts the Release workflow on that commit. It stages the core and each integration that npm
   does not have in this version, with provenance. `npm run release:stage` does the same from his
   computer and is needed for a new package. See "Set up staged releases" in `docs/integrations.md`.
   Never authenticate for him.
5. Compare the SHA-512 of each staged tarball with the verified one. Then Aaron approves them on
   npmjs.com. Only this makes them public. Do not claim provenance unless npm shows a registry
   attestation. If staging is not available, he publishes the verified tarball with
   `npm publish ./purejsimage-<version>.tgz`. Do not rebuild from a changed worktree.
6. Create the GitHub release from the same tag. Use the matching changelog section for release notes
   and mark it latest unless Aaron explicitly identifies it as a prerelease.

Never reuse or move an existing published version or public tag. If publication partially succeeds,
stop and reconcile the public state instead of deleting or overwriting evidence.

## Verify the public release

After publication, independently confirm:

1. `npm view purejsimage@<version>` reports the expected version, integrity, repository, engines,
   dependency-free runtime graph, and release time.
2. A fresh temporary project can install the registry artifact and run the same import smoke tests.
3. The npm artifact, annotated git tag, GitHub release, changelog section, and release commit all use
   the same version and commit lineage.
4. The GitHub release is visible and correctly marked latest or prerelease.
5. Start the website deployment with `gh workflow run pages.yml --ref main` and check
   `/docs/v/<version>/index.json`, `/docs/v/<old>/index.json` and `/llms.txt` when it is done.
6. `npm run docs:examples -- --published <consumer>` passes with a clean install of the registry
   version in that directory.
7. Examples with their own lockfile use the new version where they need it. `docs:examples` lists
   the older ones.
8. The offline install for agent sandboxes uses the new version. Run this once npm has it:

   ```sh
   node scripts/pin-sandboxes.ts <version>
   npx vitest run tests/sandbox-install.test.ts
   ```

   It writes the version and its SHA-512 hash from npm into `sandboxes/` and
   `docs/offline-install.md`. The website guide reads them from `sandboxes/install.sh`. This needs a
   small commit after publishing, through its own pull request. Merge it before step 5, or deploy the
   website once more.
   Raise the `version` in `sandboxes/dev-container/purejsimage/devcontainer-feature.json` by hand.

Then bring the public agent skill in `PureJsImage/skills` to the new version. It is a separate
repository with its own version and tag, and it never blocks a library release:

1. Run its recipe checks against a clean install of the registry version.
2. Add the new tasks to the skill only now. Its examples must work with the version on npm.
3. Raise the version in every manifest, tag the commit, and update the listings in its
   `SUBMISSIONS.md` that keep a fixed commit or an uploaded file.

The npm package has a copy of these skills in `npm/skills`. Before a release, replace the folder with
the `skills/` folder of the newest tag there. When a file was added or removed, change the list in
`scripts/stage-package.ts`. Do not edit the copy.

Conclude with a compact release record: version, commit, tag, npm status, GitHub release status,
provenance status, checks run, release-fuzz seed and case count, fixture or benchmark evidence, and
any remaining manual action.
