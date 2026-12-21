export const recipes = [
  { task: 'thumbnail', page: '/resize-image-nodejs/', title: 'Make a JPEG thumbnail in Node.js' },
  {
    task: 'upload',
    page: '/compress-image-before-upload/',
    title: 'Fit a JPEG under 100 KB before upload',
  },
  {
    task: 'jimp',
    page: '/guides/migrate-from-jimp/',
    title: 'Move a Jimp avatar crop to PureJsImage',
  },
  {
    task: 'sharp',
    page: '/guides/migrate-from-sharp/',
    title: 'Move a Sharp preview to PureJsImage',
  },
  {
    task: 'lambda',
    page: '/blog/sharp-aws-lambda/',
    title: 'Test a Lambda thumbnail handler locally',
  },
  {
    task: 'gsf',
    page: '/scientific/gsf/',
    title: 'Measure a height difference on a HeLa cell section',
  },
] as const

export function recipePath(page: string): string | undefined {
  const recipe = recipes.find((item) => item.page === page)
  if (recipe) return `/recipes/${recipe.task}.md`
}

export const gsfHeights = `import { rasterBlockToNumericTile } from 'purejsimage/scientific'
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { gsfReader } from 'purejsimage/scientific/readers/gsf'

const file = await gsfReader.open(await createScientificPathContext('hela-z.gsf'))
try {
  const field = await file.openDataset('surface')
  async function height(x: number, y: number) {
    for await (const block of field.readPlane({
      displayAxes: ['x', 'y'], fixedIndices: [], x, y, width: 1, height: 1,
    })) {
      const tile = rasterBlockToNumericTile(block)
      try {
        const value = tile.data[0]
        if (typeof value === 'number') return value
      } finally {
        tile.release()
      }
    }
    throw new Error('Missing height')
  }
  const a = await height(144, 81)
  const b = await height(81, 144)
  console.log(a.toExponential(), b.toExponential(), 'm')
  console.log(((a - b) * 1e9).toFixed(2), 'nm')
} finally {
  await file.close?.()
}`
