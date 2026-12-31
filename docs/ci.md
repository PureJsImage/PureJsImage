# Which tests will run?

## Quick Answer

Open **Select checks** in the GitHub Actions run of your pull request. Its summary names each test
that runs and the changed file that selected it. To get the same list before you push, commit your
edit and run these commands with Node.js 26:

```sh
rm -f .ci/store.json
gh run download --name check-store --dir .ci
node scripts/ci-scope.ts
```

The download is the list that main saved last. Without it, `ci-scope.ts` shows `No usable store` and
every test. It compares commits, so it ignores uncommitted edits.

## How a test is selected

On main, CI records the files that each test reads. A pull request runs a test again when one of
those files changed. This table shows what counts as a read.

| The test | A change that selects it |
| --- | --- |
| loads a module or reads a file | an edit, a new name or a deletion of that file |
| lists or searches a folder | also a new file in that folder |
| looks for a file that does not exist | a new file with that name |
| starts a Node.js program or a worker | the same rules, for that program |
| starts another program in the checkout | every change, unless the recorder knows the program |
| opens a page in a browser | the sources of the page, and the modules that the browser ran |

New tests always run. A change of a dependency, the compiler, the npm scripts `build`, `test:all` or
`browser:test`, `ci.yml` or a `scripts/ci-*.ts` file runs everything.

One browser bundle can contain every reader. While main records, each module that loads on use
writes its name to the console when it runs. So an edit of the PDF reader selects the browser tests
that opened a PDF, and not each test that loaded the bundle.

## Checks without a record

Some checks do not run in Vitest or Playwright. `scripts/ci-select.ts` follows the imports of their
programs instead.

| Check | What selects it |
| --- | --- |
| Imazen corpus | the codec of that format, or the code that all codecs share |
| JPEG XL smoke | the JPEG XL codec, its fixtures and its benchmark programs |
| Integrations | `packages/`, the sources of the exports that they use, and the new sizes in a release. A change in a scientific reader alone waits for the nightly run |
| Benchmark types | the harnesses of the two benchmark lanes and the types that they use |
| Measurement demos | the website, `src/analysis/` and `src/scientific/` |
| Package on Node 22 and 24 | the programs that build and check the package |
| CodeQL | any JavaScript, TypeScript or Astro file |

Every run checks generated files, types, style and the built website. An edit in `src/` or `tests/`
runs its tests on Node.js 22 and 24 too.

CodeQL scans everything on main and in the nightly run. For a pull request it leaves out `tests/`,
`browser-tests/` and `benchmark/` when the pull request changes nothing in that folder.

## Keep the tests fast

GitHub runs 20 of our jobs at the same time. The other jobs wait, so each extra minute of tests
delays every pull request.

- Test in Vitest what does not depend on the browser. A browser test runs three times.
- Declare browser tests in a `.pw.ts` file. The recorder does not see tests that a helper file
  declares. It then misses their time and what they read.
- Do not run `npm` or `git` in a browser test. The recorder cannot follow these programs, so the
  test runs on every change. Link or copy the files that the test needs from `.tmp/package`.
- Look for the entry `/` in the `reads` of `.ci/store.json`. It marks a test that runs on every
  change.

## Checks that run once a week

Two workflows never run for a pull request. Start them by hand under **Actions** when a change
concerns them.

| Workflow | What it checks |
| --- | --- |
| Find, compare and view | [About 3,800 questions](../benchmark/image-relations/README.md) to `locate`, `findCopies`, `compare` and `openView`, against recorded numbers |
| OME-Zarr external compatibility | OME-Zarr 0.5 attributes and public stores |

## Keep the list current

Only a push to main saves the list. It replaces the records of the tests that ran, and keeps the
others. If a job fails or is cancelled, the older list stays, and the next run compares with that
older commit. Pull requests only read the list. If it is missing or damaged, or if its commit is
gone, everything runs.

The nightly run, a manual run and a version tag run everything. If the nightly run fails on a test
that a pull request skipped, the recorder missed a read. Add that read to `tests/ci-record.test.ts`
or `tests/ci-bundles.test.ts` first, and then repair the recorder.
