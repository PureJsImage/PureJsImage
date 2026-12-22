// The short functions of the root entry in Node.js. Each loads its code on first use.
// They stay in a file of their own so that bundlers drop the ones an app does not call.

/** Say what is in an image file of any supported format, from its headers. */
export const inspect: typeof import('./inspect/node.ts').inspect = async (input, options) =>
  (await import('./inspect/node.ts')).inspect(input, options)
