import { Finding } from '../shared/findings.ts'
import { Page, page } from '../shared/page.ts'
import { type Connect, derived, given, sourceArea, stepKey, wholeArea } from '../step.ts'
import { Table } from '../table.ts'

// Ignore the outside rim. Count dark ink in each column against nearby paper.
function measure({ width, height, data, scale }: Page) {
  const columns = new Uint32Array(width)
  const rim = Math.floor(Math.min(width, height) * 0.02)
  let ink = 0,
    light = 0
  const d = Math.max(2, Math.round(Math.min(width, height) / 48))
  for (let y = rim; y < height - rim; y++)
    for (let x = rim; x < width - rim; x++) {
      const i = y * width + x,
        v = data[i] ?? 0
      const paper = Math.max(
        data[y * width + Math.max(0, x - d)] ?? 0,
        data[y * width + Math.min(width - 1, x + d)] ?? 0,
        data[Math.max(0, y - d) * width + x] ?? 0,
        data[Math.min(height - 1, y + d) * width + x] ?? 0,
      )
      light += v
      if (v + 38 < paper || v < 70) {
        columns[x] = (columns[x] ?? 0) + 1
        ink++
      }
    }
  const area = (width - 2 * rim) * (height - 2 * rim)
  const empty = ink < Math.max(1, area * 0.00015) && light > area * 120
  let split = 0,
    best = 0
  if (width > height * 1.05 && ink > area * 0.005) {
    // A narrow, solid binding in the middle can divide a broad white gutter.
    // Exclude its ink before checking the amount of print on either side.
    for (let x = Math.floor(width * 0.4); x < width * 0.6; ) {
      const first = x
      while (x < width && (columns[x] ?? 0) > height * 0.8) x++
      if (x - first > 0 && x - first <= width * 0.04 && !columns[first - 1] && !columns[x]) {
        for (let i = first; i < x; i++) {
          ink -= columns[i] ?? 0
          columns[i] = 0
        }
      }
      x++
    }
    let left = 0,
      start = 0
    for (let x = 0; x < width; x++) {
      const n = columns[x] ?? 0
      if (n <= height * 0.002) continue
      const center = (start + x) / 2
      const score = x - start - Math.abs(width / 2 - center) * 0.3
      if (
        Math.abs(center - width / 2) < width * 0.12 &&
        left > ink * 0.2 &&
        left < ink * 0.8 &&
        score > Math.max(best, width * 0.025)
      ) {
        best = score
        split = Math.round(center * scale)
      }
      left += n
      start = x + 1
    }
  }
  return { empty, split }
}

export const connect: Connect = (input, values, context) => {
  const key = stepKey(input, context, values)
  const { layout, image } = input
  const rectangle = sourceArea(layout, wholeArea(image))
  const table = derived(
    context,
    `${key}/table`,
    [page(context, input)],
    ([value]) => {
      const { empty, split } = measure(given(value, Page))
      const row = { ...rectangle, empty: Number(empty), twoPages: Number(split > 0), splitX: split }
      return new Table(
        1,
        Object.entries(row).map(([name, v]) => ({ name, values: Float64Array.of(v) })),
        [layout.axes[0].id, layout.axes[1].id],
      )
    },
    image.width > 1024 ? 4096 : 4 * image.width,
  )
  const found = derived(context, `${key}/facts`, [table], ([v]) => {
    const { empty, splitX } = given(v, Table).row(0)
    if (empty)
      return new Finding('Likely empty', [
        { kind: 'page', text: 'Check for faint print before discarding this page.' },
      ])
    if (splitX)
      return new Finding(`Possible two pages. Split at column ${splitX}`, [
        {
          kind: 'page',
          text: 'Two columns can look like two pages. Inspect the gap before splitting.',
        },
      ])
    return new Finding('Content detected. No clear split')
  })
  return { ...input, table, found }
}
