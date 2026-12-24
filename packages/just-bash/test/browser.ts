import assert from 'node:assert/strict'
import { isBuiltin } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { build } from 'esbuild'
import { fixture, pdf } from './files.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))

test('the command works in Chrome with the browser entry of just-bash', async (t) => {
  const { outputFiles, metafile } = await build({
    stdin: {
      contents: `import { purejsimage } from '@purejsimage/just-bash'
        import { Bash } from 'just-bash/browser'
        globalThis.shell = async (files, lines) => {
          const bash = new Bash({ cwd: '/work', customCommands: [purejsimage()], files:
            Object.fromEntries(files.map(([name, bytes]) => ['/work/' + name, new Uint8Array(bytes)])) })
          const answers = []
          for (const line of lines) answers.push(await bash.exec(line))
          return answers.map(({ stdout, stderr, exitCode }) => ({ stdout, stderr, exitCode }))
        }`,
      resolveDir: import.meta.dirname,
    },
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
    metafile: true,
    plugins: [
      {
        name: 'no gzip in the browser entry of just-bash',
        setup(build) {
          build.onResolve({ filter: /^node:zlib$/ }, ({ importer }) =>
            importer.includes('node_modules/just-bash/')
              ? { path: 'empty', namespace: 'empty' }
              : undefined,
          )
          build.onLoad({ filter: /./, namespace: 'empty' }, () => ({
            contents: 'module.exports = {}',
          }))
        },
      },
      {
        name: 'local core, see local-core.ts',
        setup(build) {
          build.onResolve({ filter: /^purejsimage(?:\/|$)/ }, ({ path, kind, pluginData }) =>
            pluginData === 'local'
              ? undefined
              : build.resolve(path, { kind, resolveDir: root, pluginData: 'local' }),
          )
        },
      },
    ],
  })
  for (const { imports } of Object.values(metafile.inputs))
    for (const { path } of imports) assert(!isBuiltin(path) && !path.endsWith('.wasm'), path)
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('**/*', (route) =>
    route.fulfill(
      route.request().url().endsWith('.js')
        ? { contentType: 'text/javascript', body: outputFiles[0]?.text ?? '' }
        : { contentType: 'text/html', body: '<!doctype html><title>shell</title>' },
    ),
  )
  await page.goto('http://localhost/')
  await page.addScriptTag({ url: 'http://localhost/shell.js', type: 'module' })
  await page.waitForFunction('globalThis.shell')
  const files = [
    ['report.pdf', [...pdf('Measured output power 23.41 dBm')]],
    ['a.webp', [...(await fixture('tests/fixtures/webp/simple-filter-256x160.webp'))]],
  ]
  const lines = [
    'purejsimage text report.pdf',
    'purejsimage view report.pdf | jq -c "[.picture, .pictureSize.width]"',
    'cat a.webp | purejsimage convert - - --format png | purejsimage inspect - | jq -c "[.format, .image.width]"',
    'purejsimage inspect https://example.com/a.png',
  ]
  const answers: unknown = await page.evaluate(
    `shell(${JSON.stringify(files)}, ${JSON.stringify(lines)})`,
  )
  assert(Array.isArray(answers))
  assert.deepEqual(
    answers.slice(0, 3).map(({ stdout, exitCode }) => [stdout, exitCode]),
    [
      ['Measured output power 23.41 dBm\n', 0],
      ['["report-view.png",952]\n', 0],
      ['["PNG",256]\n', 0],
    ],
  )
  assert.equal(answers[3].exitCode, 1)
})
