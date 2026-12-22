import { join } from 'node:path'
import { inspect, locate } from '../../src/index.ts'
import { seed } from './pairs.ts'

// Distinct exposures, channels and slices are not synthetic copies.
// They may contain matching structures, so report them separately.
const [root = '', split = 'dev'] = process.argv.slice(2)
for (const path of [
  'scanimage/test-file1-tif/test_file1.tif',
  'micro-manager/mmstack-pos0-ome-tif/MMStack_Pos0.ome.tif',
]) {
  if ((seed(path) % 3 === 0) !== (split === 'held')) continue
  const file = join(root, path)
  const dataset = (await inspect(file)).datasets?.[0]
  if (!dataset) throw Error('Missing dataset')
  const axes = dataset.axes.filter((axis) => axis.id !== 'x' && axis.id !== 'y')
  const at = Object.fromEntries(axes.map((axis) => [axis.id, 0]))
  for (const axis of axes)
    for (let i = 1; i < Math.min(10, axis.length); i++) {
      const found = await locate(file, {
        in: file,
        part: { at: { ...at, [axis.id]: i - 1 } },
        whole: { at: { ...at, [axis.id]: i } },
      })
      console.log(
        path,
        axis.id,
        i - 1,
        i,
        found.answer,
        found.answer === 'yes' ? found.share : found.reason,
      )
    }
}
