import { expect, test } from '@playwright/test'
import { detectorWindows, examplePair } from '../../examples/registered-measurements/sample.ts'
import { encodeGsf } from '../../src/scientific/readers/gsf.ts'

test('drag the visible landmark at a centered crop edge without moving a hidden neighbor', async ({
  page,
}) => {
  await page.goto('/scientific/registered/')
  const control = (id: string) => page.locator(`#rm-${id}`)
  await expect(control('save')).toBeEnabled()
  const { spd, spc, ipr } = examplePair()
  const files = {
    'map.spd': spd,
    'map.spc': spc,
    'field.ipr': ipr,
    'image.gsf': encodeGsf({ width: 512, height: 512, values: new Float32Array(512 * 512) }),
  }
  await control('files').setInputFiles(
    Object.entries(files).map(([name, bytes]) => ({
      name,
      buffer: Buffer.from(bytes),
      mimeType: 'application/octet-stream',
    })),
  )
  await expect(control('status')).toHaveText('MISSING_ALIGNMENT')
  const pair = (x: number, y: number, role = 'fit') => ({
    from: { x, y },
    to: { x: x / 128, y: y / 128 },
    role,
  })
  const request = {
    schemaVersion: 1,
    operation: 'registered-spectrum',
    imageDataset: 'surface',
    detectorDataset: 'map',
    alignment: {
      pairId: await control('pair').inputValue(),
      direction: 'image-to-detector',
      kind: 'landmarks',
      model: 'affine',
      reflected: false,
      pairs: [
        pair(0, 0),
        pair(512, 0),
        pair(0, 512),
        pair(512, 512),
        pair(127, 256, 'checkpoint'),
        pair(130, 256, 'checkpoint'),
      ],
    },
    recipe: {
      roi: {
        schemaVersion: 1,
        id: 'whole',
        coordinateSpace: 'pixel',
        axisIds: ['x', 'y'],
        fixedIndices: [],
        geometry: { kind: 'rectangle', x: 0, y: 0, width: 512, height: 512 },
      },
      windows: detectorWindows,
    },
  }
  await control('request-file').setInputFiles({
    name: 'request.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(request)),
  })
  await expect(control('image-size')).toHaveText('256 × 256 at (128, 128)')
  await control('tab-alignment').click()
  await expect(control('evidence')).toContainText('2 held out')
  await control('image').scrollIntoViewIfNeeded()
  const box = await control('image').boundingBox()
  if (!box) throw new Error('Missing image preview')
  const scale = Math.min(box.width - 52, box.height - 32) / 256
  const left = box.x + box.width / 2 - 128 * scale
  const middle = box.y + box.height / 2
  // At x=128 the invisible point at 127 is closer than the visible square at 130.
  await page.mouse.move(Math.floor(left), middle)
  await page.mouse.down()
  await page.mouse.move(left + 32 * scale, middle)
  await page.mouse.up()
  await expect(page.getByLabel('Pair 5 Img x')).toHaveValue('127')
  expect(Number(await page.getByLabel('Pair 6 Img x').inputValue())).toBeCloseTo(160, -1)
  await expect(control('count')).toHaveText('16')
})
