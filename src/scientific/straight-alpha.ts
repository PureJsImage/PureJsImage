import type { ScientificComponentDescriptor } from './dataset.ts'

export function hasAssociatedAlpha(components: readonly ScientificComponentDescriptor[]) {
  return (
    components.at(-1)?.associatedAlpha &&
    ((components.length === 2 && components[0]?.kind === 'intensity') ||
      (components.length === 4 && components[0]?.kind === 'red'))
  )
}

/** Divide the colors in a packed tile by opacity. A transparent pixel has no color. */
export function straighten(
  data: Uint8Array | Uint16Array | Float32Array | Float64Array,
  channels: number,
) {
  const max = data instanceof Uint8Array ? 255 : data instanceof Uint16Array ? 65535 : 1
  for (let end = channels - 1; end < data.length; end += channels) {
    const alpha = data[end] ?? 0
    if (alpha === max) continue
    for (let c = end - channels + 1; c < end; c++) {
      const value = alpha === 0 ? 0 : (data[c] ?? 0) / alpha
      data[c] = max === 1 ? value : Math.min(max, Math.round(value * max))
    }
  }
}
