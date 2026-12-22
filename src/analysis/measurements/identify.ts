// Apart from source.ts, so that counting reads does not load the hash. No import() here: a page that
// opened a file must still work offline.
import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { limitExceeded } from '../../errors.ts'
import type { ScientificDatasetResourceIdentity } from '../../scientific/reader.ts'
import { hashImageSource } from '../../source-identity.ts'
import {
  identityChunkBytes,
  type MeasurementLimits,
  type MeasurementResource,
  resourceBytes,
} from './source.ts'

export async function identifyResources(
  resources: readonly MeasurementResource[],
  limits: Required<MeasurementLimits>,
  options: AbortOptions & { readonly onIdentityProgress?: (read: number, total: number) => void },
) {
  const bytes = resourceBytes(resources)
  if (bytes > limits.maxIdentityBytes)
    throw limitExceeded(`Source identity exceeds ${limits.maxIdentityBytes} bytes`)
  const identities: ScientificDatasetResourceIdentity[] = []
  let reads = 0
  let largestRead = 0
  let observed = 0
  for (const { id, source } of resources) {
    throwIfAborted(options.signal)
    let previous = 0
    const identity = await hashImageSource(source, {
      ...options,
      chunkBytes: identityChunkBytes,
      maxBytes: limits.maxIdentityBytes - observed,
      onProgress({ bytesRead }) {
        const amount = bytesRead - previous
        if (amount > 0) reads++
        largestRead = Math.max(largestRead, amount)
        previous = bytesRead
        observed += amount
        options.onIdentityProgress?.(observed, bytes)
      },
    })
    identities.push(Object.freeze({ id, identity }))
  }
  return Object.freeze({
    identities: Object.freeze(identities),
    observed: Object.freeze({ reads, bytes: observed, largestRead }),
  })
}
