/** The bytes of each open PDF, for readers that take one in place of a file. */
export const openedBytes = new WeakMap<object, Uint8Array>()
