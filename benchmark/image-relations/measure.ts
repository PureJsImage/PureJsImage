import { normalize } from '../../src/locate/features.ts'
import { match } from '../../src/locate/match.ts'
import { pairs, read, sources } from './pairs.ts'

const [root = '', split = 'dev', from = '0', to = '1', negatives = '0'] = process.argv.slice(2)
const { test, screens, extra } = sources(root, split === 'held')
for (let i = Number(from); i < Math.min(test.length, Number(to)); i++) {
  const file = test[i],
    page = screens.filter((f) => f !== file)[i % (screens.length - 1)],
    other = extra[i]
  if (!file || !page || !other) throw Error('Missing source')
  const whole = await read(file)
  for await (const pair of pairs(file, page, await read(other))) {
    const { name, part, back, box = [0, 0, part.width, part.height] } = pair
    const start = performance.now(),
      r = match(pair.measured ? { ...part, data: normalize(pair.measured) } : part, pair.whole)
    let error = 0
    if (back && r.answer === 'yes') {
      for (const x of [box[0], box[2]])
        for (const y of [box[1], box[3]]) {
          const [u, v] = back(x, y),
            p = r.toWhole(x, y)
          error = Math.max(error, Math.hypot(u - p.x, v - p.y))
        }
    } else if (back) error = Infinity
    let labelled = 0
    if (r.answer === 'yes' && pair.box)
      for (const region of r.regions) {
        const width = Math.min(region.x + region.width, box[2]) - Math.max(region.x, box[0])
        const height = Math.min(region.y + region.height, box[3]) - Math.max(region.y, box[1])
        labelled += Math.max(0, width) * Math.max(0, height)
      }
    console.log(
      i,
      name,
      r.answer,
      (error / Math.max(pair.whole.width, pair.whole.height)).toFixed(5),
      error.toFixed(2),
      Math.round(performance.now() - start),
      r.answer === 'yes' ? r.share.toFixed(3) : '-',
      r.answer === 'yes' ? r.kind : '-',
      pair.box ? (labelled / ((box[2] - box[0]) * (box[3] - box[1]))).toFixed(3) : '-',
    )
  }
  for (let j = 0; j < Number(negatives); j++) {
    const other = extra[(i + j) % extra.length]
    if (other) console.log(i, 'unrelated', match(await read(other), whole).answer)
  }
}
