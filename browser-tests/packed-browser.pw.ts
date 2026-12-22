import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { buildPackedBrowser } from '../scripts/check-packed-browser.ts'
import { stagedPackage } from '../scripts/stage-package.ts'

type PackedBrowser = {
  root: typeof import('purejsimage/browser')
  browser: typeof import('purejsimage/browser')
  inspector: typeof import('purejsimage/inspect')
  blocks: typeof import('purejsimage/blocks')
  convert: typeof import('purejsimage/convert')
  measurements: typeof import('purejsimage/analysis/measurements')
  scientific: typeof import('purejsimage/scientific/browser')
  png: typeof import('purejsimage/codecs/png')
}

async function installedBundle() {
  const cwd = await mkdtemp(join(tmpdir(), 'purejsimage browser consumer '))
  try {
    const env = { ...process.env, npm_config_cache: join(cwd, 'cache'), npm_config_offline: 'true' }
    const tarball = execFileSync(
      'npm',
      ['pack', stagedPackage, '--ignore-scripts', '--silent', '--pack-destination', cwd],
      { encoding: 'utf8', env },
    ).trim()
    await writeFile(join(cwd, 'package.json'), '{"private":true}\n')
    execFileSync(
      'npm',
      ['install', '--ignore-scripts', '--no-audit', '--no-fund', join(cwd, tarball)],
      {
        cwd,
        env,
      },
    )
    return await buildPackedBrowser(cwd)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

test('installed browser imports are inert and work without the measurement CLI', async ({
  page,
}) => {
  const body = await installedBundle()
  const bytes = await readFile('tests/fixtures/scientific-containers/raman.wdf')
  const request = await readFile('examples/verified-measurements/raman.json', 'utf8')
  await page.route('/packed.js', (route) => route.fulfill({ contentType: 'text/javascript', body }))
  await page.route('/packed.html', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto('/packed.html')
  const result = await page.evaluate(
    async ({ url, data, request }) => {
      const accesses: string[] = []
      for (const key of ['process', 'Buffer', 'require', 'fetch', 'Worker', 'setInterval']) {
        Object.defineProperty(globalThis, key, {
          configurable: true,
          get() {
            accesses.push(key)
            throw new Error(`Unexpected browser access to ${key}`)
          },
        })
      }
      const before = new Set(Reflect.ownKeys(globalThis))
      const api: PackedBrowser = await import(url)
      const added = Reflect.ownKeys(globalThis)
        .filter((key) => !before.has(key))
        .map(String)
      const images = api.root.createImageLibrary([api.png.pngCodec])
      const png = await images.fromImageData(new ImageData(1, 1)).png().toUint8Array()
      const file = new File([Uint8Array.from(data)], 'raman.wdf')
      const point = await api.inspector.readPoint(file, { x: 1, y: 1, channel: 2 })
      const preview = await api.inspector.preview(file, { channel: 2 })
      const chain = api.blocks.openImage(file, { channel: 2 }).statistics()
      const statistics = (await chain.table()).row(0)
      const converted = await api.convert.convert(png, { format: 'webp', lossless: true })
      const { primary } = api.scientific.createScientificFileContext(file)
      const session = await api.measurements.openMeasurement({
        kind: 'wdf',
        source: primary.source,
      })
      try {
        const plan = await session.plan(
          api.measurements.parseMeasurementRequest(JSON.parse(request)),
        )
        const run = await session.run(plan)
        return {
          sameBrowserEntry: api.root.createImageLibrary === api.browser.createImageLibrary,
          sameBlocks:
            api.root.openImage === api.blocks.openImage && api.root.runMany === api.blocks.runMany,
          native: [point.value, point.valid, point.selection.fixed[0]?.coordinate],
          statistics: [statistics.width, statistics.height, statistics.count],
          display: [preview.width, preview.height, preview.selection?.fixed[0]?.index],
          converted: [converted.mimeType, converted.width, converted.height],
          signature: Array.from(png.subarray(0, 8)),
          ratios: Array.from(run.values.slice(-4)),
          accesses,
          added,
        }
      } finally {
        await session.close()
      }
    },
    { url: '/packed.js', data: Array.from(bytes), request },
  )
  expect(result).toEqual({
    sameBrowserEntry: true,
    sameBlocks: true,
    native: [25, true, 575],
    statistics: [3, 2, 6],
    display: [3, 2, 2],
    converted: ['image/webp', 1, 1],
    signature: [137, 80, 78, 71, 13, 10, 26, 10],
    ratios: [3, 3, 3, 3],
    accesses: [],
    added: [],
  })
})
