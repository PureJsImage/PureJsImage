// The short functions of the root entry in browsers. Each loads its code on first use.
// They stay in a file of their own so that bundlers drop the ones an app does not call.

/** Say what is in an image file of any supported format, from its headers. */
export const inspect: typeof import('./inspect/index.ts').inspect = async (input, options) =>
  (await import('./inspect/index.ts')).inspect(input, options)
