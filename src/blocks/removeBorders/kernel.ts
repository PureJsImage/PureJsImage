import { Finding } from '../shared/findings.ts'
import { brightness, paper, samples } from '../shared/page.ts'
import {
  type Connect,
  derived,
  given,
  ownValue,
  pixelImage,
  stepKey,
  withoutObjects,
} from '../step.ts'

function strip(counts: Float64Array, size: number) {
  let i = 0
  while (i < counts.length && (counts[i] ?? 0) >= size * 0.8) i++
  return i === counts.length ? 0 : i
}

export const connect: Connect = (input, values, context) => {
  const full = paper(input)
  const { image } = input
  const { width, height, channels, type, kind } = image
  const key = stepKey(input, context, values)
  const wide = Math.min(8192, Math.floor(width * 0.15) + 1),
    tall = Math.min(8192, Math.floor(height * 0.15) + 1)
  const edges = ownValue(context, {
    image,
    key: `${key}/edges`,
    needs: [],
    block: 256,
    bytes: 16 * (wide + tall),
    begin() {
      const left = new Float64Array(wide),
        right = new Float64Array(wide),
        top = new Float64Array(tall),
        bottom = new Float64Array(tall)
      return {
        add(tile) {
          const data = samples(tile)
          for (let j = 0; j < tile.height; j++) {
            const y = tile.y + j,
              b = height - 1 - y
            if (y >= tall && b >= tall && tile.x >= wide && tile.x + tile.width <= width - wide)
              continue
            for (let x = tile.x, i = j * tile.stride; x < tile.x + tile.width; x++, i += channels) {
              const v = brightness(data, i, channels)
              if (full === 1 ? !v : v >= full * 0.25) continue
              const r = width - 1 - x
              if (x < wide) left[x] = (left[x] ?? 0) + 1
              if (r < wide) right[r] = (right[r] ?? 0) + 1
              if (y < tall) top[y] = (top[y] ?? 0) + 1
              if (b < tall) bottom[b] = (bottom[b] ?? 0) + 1
            }
          }
        },
        finish: () =>
          Uint32Array.of(
            strip(left, height),
            strip(top, width),
            strip(right, height),
            strip(bottom, width),
          ),
      }
    },
  })
  const made = pixelImage(
    context,
    image,
    { key, type, kind, channels, values: [edges] },
    (tile, area, out, [value]) => {
      const [l = 0, t = 0, r = 0, b = 0] = given(value, Uint32Array)
      const data = samples(tile)
      const white = full === 1 ? 0 : full
      for (let y = 0, k = 0; y < area.height; y++, k += area.width * channels) {
        const begin = Math.max(0, Math.min(area.width, l - area.x)) * channels
        const end = Math.min(area.width, Math.max(0, width - r - area.x)) * channels
        out.fill(white, k, k + area.width * channels)
        if (y + area.y >= t && y + area.y < height - b)
          out.set(data.subarray(y * tile.stride + begin, y * tile.stride + end), k + begin)
      }
    },
  )
  const found = derived(context, `${key}/report`, [edges], ([v]) => {
    const sides = given(v, Uint32Array)
    return new Finding(
      `Pixels cleared on the left, top, right and bottom: ${sides.join(', ')}`,
      sides.some(Boolean)
        ? [{ kind: 'border', text: 'Check for print near the cleared edges.' }]
        : [],
    )
  })
  return {
    ...withoutObjects(input),
    image: made,
    counted: [...(input.counted ?? []), { step: context.step, value: () => found }],
  }
}
