# Read scientific samples

Inspect the actual file first. Match the dataset, plane, channel and coordinates to the question. Dataset and pixel indices start at zero. Check axis names and units in the header. A preview uses display scaling and can turn measured values into colors.

For a single-plane Gwyddion height map, save this as `point.mjs` next to the file.

```js
import { inspect, readPoint, extract } from 'purejsimage/inspect'
import { writeFile } from 'node:fs/promises'

const src = 'hela-z.gsf'
const info = await inspect(src)
const [surface] = info.datasets ?? []
if (info.status !== 'open' || info.datasetCount !== 1 ||
    !surface?.operations.includes('point') || !surface.operations.includes('extract')) {
  throw new Error('Check dataset and operations before sampling')
}
const point = await readPoint(src, { x: 144, y: 81 })
if (!point.valid) throw new Error('Missing sample')
console.log(point.value, point.unit)
const { npy, sidecar } = await extract(src, {
  region: { x: 143, y: 81, width: 3, height: 2 }
})
await writeFile('heights.npy', npy, { flag: 'wx' })
const { shape, dtype } = JSON.parse(sidecar)
console.log(shape, dtype) // [ 2, 3 ] <f4
```

For a browser, pass a local File and offer the bytes as a download. Keep the sidecar when positions and units matter. Use `preview` only to visualize the region. Follow the installed `docs/inspect.md` for `dataset`, `at`, `channel` and paged datasets. Do not silently accept a suggested plane.

Missing values differ from zero. Preserve precision, signedness and units. A height unit alone gives no lateral calibration. A table of objects has `area` in pixels, and `physicalArea` with its unit in `columns` only when the file stores the pixel spacing. If it is missing, report pixels and ask for spacing before converting to physical area. Explain any partial data or missing slices. Do not infer medical conclusions from pixel values.

## Multiple channels or depths

For Leica LIF, check each dataset's `axes` for the lengths and IDs of channel, time and depth. The inspector may omit channel names. Ask for the missing choices when the request is ambiguous. For a specific plane, `await openImage(file, { channel: c, at: { z: k } }).pixels()` from `purejsimage` returns typed `data` with `width` and `height` on a stack with a z axis. For a requested projection, combine the original values across all requested planes before any display scaling.
