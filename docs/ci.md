# Which tests will run?

## Quick Answer

Use Node.js 26 in a checkout of the repository. To see the tests for the current commit, run

```sh
node scripts/ci-scope.ts
```

Without a saved list, the output includes `No usable store` and every test.
If you have the main run's cache file, pass its path as the first argument.
The command compares commits. It ignores uncommitted edits.

## Read the job summary

Open **Select checks** on the Actions run. Each line pairs a test with a file that selected it.
A directory search can select a test when you add a file. A failed lookup can select a test
when you create the missing file. A rename counts as a deletion and an addition.
Expand **Skipped checks** to see what did not run. The time estimate adds up the durations
of the skipped test files. Several workers can run at once, so the pull request usually
saves less time on the clock.

Vitest records loaded modules and file reads. The browser list groups requests by spec and
browser, including requests from workers. A JavaScript bundle can contain several readers.
Changing one of them selects tests that requested the bundle. If CI cannot map a script to
its inputs, it includes the test on every change to `src`.

The corpus programs, integration consumers and benchmark type checks use the folder lists
in `scripts/ci-select.ts`. Every run checks generated files, types, style and the built guides.
CodeQL checks source changes.

## Keep the list current

Only main in the upstream repository saves the list. A nightly run replaces it.
After a merge, main records the selected tests again and keeps the other entries.
Pull requests read the list. A missing or damaged list, an unrelated commit or a change
to the recorder triggers a full run. If a nightly run catches a failure that selection
missed, add a regression test for that read before narrowing the selection again.
