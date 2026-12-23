import type { Plugin } from 'esbuild'

/**
 * Leaves out what `inspect`, `convert`, `openImage` and `run` load on use. An app that calls none
 * of them never loads it, but esbuild would still write all of it, about 4 MB.
 */
export const leaveOutLoadedOnUse: Plugin = {
  name: 'leave-out-loaded-on-use',
  setup(build) {
    build.onResolve({ filter: /^\./ }, ({ importer, kind }) =>
      kind === 'dynamic-import' &&
      /[\\/]src[\\/](?:blocks[\\/].+|(?:browser|node)-functions\.ts$)/u.test(importer)
        ? { external: true }
        : undefined,
    )
  },
}
