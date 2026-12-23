/** Scores objects against labels that people made. A count alone can be right for wrong objects. */

/** One number for each pixel: 0 is background, and every other number is one object. */
export type LabelImage = ArrayLike<number>

export interface LabelScore {
  /** 2 x matched / (found + expected). It is 1 when both images are empty. */
  readonly f1: number
  readonly matched: number
  readonly found: number
  readonly expected: number
}

function areasOf(labels: LabelImage) {
  const areas = new Map<number, number>()
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i] ?? 0
    if (label) areas.set(label, (areas.get(label) ?? 0) + 1)
  }
  return areas
}

/**
 * Two objects match when they share more than half of the pixels that belong to either of them. An
 * object can have only one such partner, so no choice between partners is needed.
 */
export function scoreLabels(found: LabelImage, expected: LabelImage): LabelScore {
  if (found.length !== expected.length)
    throw Error(`The images have ${found.length} and ${expected.length} pixels`)
  const [areas, wanted] = [areasOf(found), areasOf(expected)]
  const shared = new Map<number, Map<number, number>>()
  for (let i = 0; i < found.length; i++) {
    const [a, b] = [found[i] ?? 0, expected[i] ?? 0]
    if (!a || !b) continue
    const partners = shared.get(a) ?? new Map<number, number>()
    shared.set(a, partners)
    partners.set(b, (partners.get(b) ?? 0) + 1)
  }
  let matched = 0
  for (const [a, partners] of shared)
    for (const [b, both] of partners) {
      const either = (areas.get(a) ?? 0) + (wanted.get(b) ?? 0) - both
      if (both / either > 0.5) matched++
    }
  const total = areas.size + wanted.size
  return {
    f1: total ? (2 * matched) / total : 1,
    matched,
    found: areas.size,
    expected: wanted.size,
  }
}

/** Number the groups of marked pixels, so that a mask can be scored. Corners touch, unless told. */
export function labelsOfMask(mask: LabelImage, width: number, corners = true): Uint32Array {
  const labels = new Uint32Array(mask.length)
  const height = mask.length / width
  const waiting: number[] = []
  let last = 0
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || labels[start]) continue
    labels[start] = ++last
    waiting.push(start)
    for (let at = waiting.pop(); at !== undefined; at = waiting.pop()) {
      const [x, y] = [at % width, Math.floor(at / width)]
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (!corners && dx && dy) continue
          const [nx, ny] = [x + dx, y + dy]
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
          const next = ny * width + nx
          if (!mask[next] || labels[next]) continue
          labels[next] = last
          waiting.push(next)
        }
    }
  }
  return labels
}
