import { Finding } from '../shared/findings.ts'
import { Page, page, paper, samples } from '../shared/page.ts'
import { type Connect, derived, given, pixelImage, stepKey, withoutObjects } from '../step.ts'

// Estimate paper white from the brightest tenth of each patch. Limit the gain
// over dark patches and patches with many midtones, such as photographs.
function light({ width, height, data }: Page, size: number) {
  const across = Math.ceil(width / size),
    down = Math.ceil(height / size)
  const gains = new Float32Array(across * down)
  const bins = new Uint32Array(256)
  for (let j = 0, k = 0; j < down; j++)
    for (let i = 0; i < across; i++, k++) {
      bins.fill(0)
      let n = 0
      for (let y = j * size; y < Math.min(height, (j + 1) * size); y++) {
        for (let x = i * size; x < Math.min(width, (i + 1) * size); x++) {
          const value = data[y * width + x] ?? 0
          bins[value] = (bins[value] ?? 0) + 1
          n++
        }
      }
      let white = 255,
        seen = 0
      while (white > 0) {
        seen += bins[white] ?? 0
        if (seen >= n / 10) break
        white--
      }
      let tones = 0
      for (let v = Math.ceil(white * 0.25); v < white * 0.9; v++) tones += bins[v] ?? 0
      gains[k] = white < 80 ? 1 : Math.min(tones > 0.25 * n ? 1.04 : 2.5, 255 / white)
    }
  return gains
}

export const connect: Connect = (input, values, context) => {
  const full = paper(input)
  const { image } = input
  const { width, height, channels, type, kind } = image
  const key = stepKey(input, context, values)
  const scale = Math.ceil(Math.max(width, height) / 1024)
  const size = Math.max(4, Math.ceil(Math.min(width, height) / scale / 24))
  const step = scale * size,
    across = Math.ceil(width / step),
    down = Math.ceil(height / step)
  const gains = derived(
    context,
    `${key}/light`,
    [page(context, input)],
    ([p]) => light(given(p, Page), size),
    4 * across * down + 1024,
  )
  const made = pixelImage(
    context,
    image,
    { key, type, kind, channels, values: [gains], keep: true },
    (tile, area, out, [value]) => {
      const gain = given(value, Float32Array)
      const data = samples(tile)
      const colors = channels >= 3 ? 3 : 1
      for (let y = 0, k = 0; y < area.height; y++) {
        const v = Math.min(down - 1, Math.max(0, (y + area.y + 0.5) / step - 0.5))
        const top = Math.floor(v),
          bottom = Math.min(down - 1, top + 1),
          dy = v - top
        for (let x = 0, i = y * tile.stride; x < area.width; x++) {
          const u = Math.min(across - 1, Math.max(0, (x + area.x + 0.5) / step - 0.5))
          const left = Math.floor(u),
            right = Math.min(across - 1, left + 1),
            dx = u - left
          const a =
            (gain[top * across + left] ?? 1) * (1 - dx) + (gain[top * across + right] ?? 1) * dx
          const b =
            (gain[bottom * across + left] ?? 1) * (1 - dx) +
            (gain[bottom * across + right] ?? 1) * dx
          let factor = a + (b - a) * dy
          // Strong color is unlikely to be paper. Taper the gain before a
          // bright channel clips, preserving the ratios of the three colors.
          if (colors === 3) {
            const r = data[i] ?? 0,
              g = data[i + 1] ?? 0,
              b = data[i + 2] ?? 0
            const high = Math.max(r, g, b)
            const chroma = (high - Math.min(r, g, b)) / full
            if (chroma > 0.06)
              factor = Math.min(
                full / high,
                1 + (factor - 1) * Math.max(0, 1 - (chroma - 0.06) * 10),
              )
          }
          for (let c = 0; c < colors; c++)
            out[k++] = Math.min(full, Math.round((data[i++] ?? 0) * factor))
          if (channels > colors) out[k++] = data[i++] ?? 0
        }
      }
    },
  )
  const found = derived(context, `${key}/report`, [gains], ([v]) => {
    const max = Math.max(...given(v, Float32Array))
    return new Finding(
      `Maximum brightness gain ${max.toFixed(2)}`,
      max > 1.3 ? [{ kind: 'light', text: 'Check highlights in photos after evenLight.' }] : [],
    )
  })
  return {
    ...withoutObjects(input),
    image: made,
    counted: [...(input.counted ?? []), { step: context.step, value: () => found }],
  }
}
