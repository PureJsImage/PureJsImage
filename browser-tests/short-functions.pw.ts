import { expect, type Page, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'

/** Open a page with one script. Give the requests, and the source files that the script holds. */
async function open(page: Page, contents: string) {
  const { outputFiles, metafile } = await build({
    stdin: { contents, resolveDir: process.cwd() },
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    metafile: true,
  })
  const requests: string[] = []
  page.on('request', (request) => requests.push(new URL(request.url()).pathname))
  await page.route('/short/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/short/page.html') return route.fulfill({ contentType: 'text/html', body: '' })
    if (path === '/short/app.js')
      return route.fulfill({ contentType: 'text/javascript', body: outputFiles[0]?.text ?? '' })
    return route.fulfill({ path: path.replace('/short', 'docs-astro/public/demo-data/app/copies') })
  })
  await page.goto('/short/page.html')
  const red = { width: 40, height: 30, channels: 3, background: 'red' } as const
  const png = Array.from(await sharp({ create: red }).png().toBuffer())
  const result = await page.evaluate(async (png) => {
    const path = '/short/app.js'
    const app: { run: (png: Uint8Array) => Promise<unknown> } = await import(path)
    return app.run(Uint8Array.from(png))
  }, png)
  const sources = Object.values(metafile.outputs)
    .flatMap(({ inputs }) => Object.entries(inputs))
    .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
    .map(([path]) => path)
  return { requests, result, sources }
}

const otherCodecs = (sources: readonly string[]) =>
  sources.filter((path) =>
    /src\/(?:codec-entries\/(?!jpeg\.)|codecs\/(?!jpeg-)[a-z0-9]+-(?:decode|encode)\.)/u.test(path),
  )

test('createInspect for JPEG reads a photo and asks for no other codec', async ({ page }) => {
  const { requests, result, sources } = await open(
    page,
    `import { jpegCodec } from './src/codec-entries/jpeg.ts'
    import { createInspect } from './src/tools.ts'
    const inspect = createInspect({ codecs: [jpegCodec] })
    export async function run(png) {
      const photo = await inspect(await (await fetch('/short/crop.jpg')).blob())
      const other = await inspect(new File([png], 'red.png'))
      const [{ width, height }] = photo.datasets
      return {
        photo: [photo.status, photo.format, width, height],
        other: [other.status, other.format, other.message],
      }
    }`,
  )
  expect(result).toEqual({
    photo: ['open', 'JPEG', 368, 274],
    other: ['unsupported', 'PNG', expect.stringContaining('no codec or reader')],
  })
  expect(requests).toEqual(['/short/page.html', '/short/app.js', '/short/crop.jpg'])
  expect(sources).toContain('src/codec-entries/jpeg.ts')
  expect(otherCodecs(sources)).toEqual([])
})

test('createFindCopies for JPEG finds the source of a crop and asks for no other codec', async ({
  page,
}) => {
  const { requests, result, sources } = await open(
    page,
    `import { jpegCodec } from './src/codec-entries/jpeg.ts'
    import { createFindCopies } from './src/tools.ts'
    const findCopies = createFindCopies({ codecs: [jpegCodec] })
    export async function run(png) {
      const files = []
      for (const name of ['crop.jpg', 'small.jpg', 'left.jpg'])
        files.push(new File([await (await fetch('/short/' + name)).blob()], name))
      const all = await findCopies([...files, new File([png], 'red.png')])
      const { places } = await findCopies(files, { of: files[0], index: all.index })
      return {
        links: all.links.map(({ from, to, kind }) => [from, to, kind]),
        failed: all.failed,
        places: places.map(({ picture, kind }) => [picture.file.name, kind]),
      }
    }`,
  )
  expect(result).toEqual({
    links: [['crop.jpg', 'small.jpg', 'inside']],
    failed: [{ file: 'red.png', message: expect.stringContaining('no codec or reader') }],
    places: [
      ['crop.jpg', 'identical'],
      ['small.jpg', 'inside'],
    ],
  })
  expect(requests).toEqual([
    '/short/page.html',
    '/short/app.js',
    '/short/crop.jpg',
    '/short/small.jpg',
    '/short/left.jpg',
  ])
  // The part that makes previews also holds the PNG codec. It opens no PNG file.
  expect(otherCodecs(sources).filter((path) => !path.includes('png'))).toEqual([])
})
