import { brightness, paper, samples } from '../shared/page.ts'
import { type Connect, pixelImage, stepKey, withoutObjects } from '../step.ts'

export const connect: Connect = (input, values, context) => {
  const full = paper(input)
  const { image } = input
  const { channels, type, kind } = image
  const made = pixelImage(
    context,
    image,
    { key: stepKey(input, context, values), kind, type, channels, reach: [1, 1] },
    (tile, area, out) => {
      const data = samples(tile)
      const { stride } = tile
      for (let y = area.y, k = 0; y < area.y + area.height; y++) {
        let i = (y - tile.y) * stride + (area.x - tile.x) * channels
        for (let x = area.x; x < area.x + area.width; x++, i += channels) {
          const value = brightness(data, i, channels)
          let from = i
          // Keep even a one-pixel stroke if one neighbour has a similar shade.
          if (x && y && x < image.width - 1 && y < image.height - 1) {
            const margin = full * 0.25
            const dark = value < full / 2
            let isolated = true
            for (let dy = -1; dy <= 1 && isolated; dy++)
              for (let dx = -1; dx <= 1; dx++) {
                if (!dx && !dy) continue
                const other = brightness(data, i + dy * stride + dx * channels, channels)
                if (dark ? other <= value + margin : other >= value - margin) {
                  isolated = false
                  break
                }
              }
            if (isolated) from = i - channels
          }
          for (let c = 0; c < channels; c++) out[k++] = data[from + c] ?? 0
        }
      }
    },
  )
  return {
    ...withoutObjects(input),
    image: made,
    advice: [
      ...(input.advice ?? []),
      {
        kind: 'specks',
        text: 'Check small punctuation after despeckle. Single dots can disappear.',
      },
    ],
  }
}
