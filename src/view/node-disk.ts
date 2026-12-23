import type { TemporaryStore } from '../runtime.ts'

/** A temporary file, or nothing when files cannot be made here. */
export async function nodeDisk(expectedBytes: number): Promise<TemporaryStore | undefined> {
  const { createNodeRuntime } = await import('../node-runtime.ts')
  try {
    return await createNodeRuntime({ temporaryFiles: true }).createTemporaryStore({
      expectedBytes,
      prefix: 'purejsimage-view-',
      // The view has its own store in memory, which counts against its limit.
      maxMemoryBytes: 0,
    })
  } catch {
    return undefined
  }
}
