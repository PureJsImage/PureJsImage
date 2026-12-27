import type { Gray } from '../pdf-pages/marks.ts'

/** One strip of ink on white paper, separated from the picture by a clear gap. */
export function captionTop({ data, width, height }: Gray) {
  let ink = false,
    gap = 0
  for (let y = height - 1; y > height * 0.75; y--) {
    let dark = 0
    for (let x = 0, i = y * width; x < width; x++, i++) if ((data[i] ?? 255) < 205) dark++
    if (dark > 2) {
      if (dark > width / 2) return
      ink = true
      gap = 0
    } else if (ink && ++gap >= 10) return y
  }
}
