import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, type Page } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import {
  defaults,
  exampleCode,
  type Host,
  hosts,
  type Settings,
} from '../docs-astro/src/scripts/upload-worker/settings.ts'
import { stagedPackage } from '../scripts/stage-package.ts'

function install(cwd: string) {
  const env = { ...process.env, npm_config_cache: join(cwd, 'cache'), npm_config_offline: 'true' }
  const file = execFileSync(
    'npm',
    ['pack', stagedPackage, '--silent', '--ignore-scripts', '--pack-destination', cwd],
    { env, encoding: 'utf8' },
  ).trim()
  writeFileSync(join(cwd, 'package.json'), '{"private":true,"type":"module"}')
  execFileSync('npm', ['install', '--no-audit', '--ignore-scripts', '--no-fund', join(cwd, file)], {
    cwd,
    env,
  })
  const entry = join(cwd, 'node_modules/purejsimage/dist/convert/node.js')
  expect(
    execFileSync(
      process.execPath,
      ['--input-type=module', '-e', "console.log(import.meta.resolve('purejsimage/convert'))"],
      { cwd, encoding: 'utf8' },
    ).trim(),
  ).toBe(pathToFileURL(entry).href)
  expect(
    readFileSync(entry).equals(readFileSync(join(stagedPackage, 'dist/convert/node.js'))),
  ).toBe(true)
  expect(readFileSync(join(cwd, 'node_modules/purejsimage/package.json'), 'utf8')).toBe(
    readFileSync(join(stagedPackage, 'package.json'), 'utf8'),
  )
}

// The event and storage are local. Each file saved by Lambda must match the CLI.
const event = `
import {readFileSync,writeFileSync} from 'node:fs'
const event = {image: readFileSync(process.argv[2]).toString('base64')}
const response=await handler(event)
for(const [name,item] of Object.entries(response)){
  writeFileSync('stored-'+name,Buffer.from(item.image,'base64'))
}
`

// Use the web build with a streaming Request. Some page engines omit Request.body.
const request = `
import {readFileSync,writeFileSync} from 'node:fs'
import endpoint from './web/Worker.js'
const body=readFileSync(process.argv[2])
const reply=await endpoint.fetch(new Request('https://example.org/',{method:'POST',body}))
process.stdout.write(String(reply.status))
if(reply.ok){
  for(const [key,file] of await reply.formData()){
    writeFileSync('worker-'+key,new Uint8Array(await file.arrayBuffer()))
  }
}
`

async function run(
  cwd: string,
  page: Page,
  input: string,
  choice: Settings,
  refused: boolean,
  sources: Map<Host, string>,
) {
  for (const host of hosts) {
    const text = sources.get(host)
    expect(text).toBe(exampleCode(choice, host))
    if (!text) throw Error('Missing program')
    expect(text).not.toContain('\n\n\n')
    expect(text.slice(0, 750)).toContain('return convertMany(input, recipes, options)')
    writeFileSync(join(cwd, `${host}.mjs`), text)
  }
  writeFileSync(join(cwd, 'event.mjs'), `import {handler} from './Lambda.mjs'\n${event}`)
  for (const file of ['Node.js.mjs', 'event.mjs']) {
    const processResult = spawnSync(process.execPath, [file, input], { cwd, encoding: 'utf8' })
    if (refused) {
      expect(processResult.status).toBe(1)
      expect(processResult.stderr).toMatch(/UNSUPPORTED_OPERATION|LIMIT_EXCEEDED/)
    } else expect(processResult.status, processResult.stderr).toBe(0)
  }

  const bundle = await build({
    absWorkingDir: cwd,
    entryPoints: ['Browser.mjs', 'Worker.mjs'],
    outdir: 'web',
    bundle: true,
    format: 'esm',
    platform: 'browser',
    metafile: true,
  })
  expect(Object.keys(bundle.metafile.inputs)).toContain(
    'node_modules/purejsimage/dist/convert/index.js',
  )
  writeFileSync(join(cwd, 'request.mjs'), request)
  const status = execFileSync(process.execPath, ['request.mjs', input], { cwd, encoding: 'utf8' })
  expect(status.trim()).toBe(refused ? '422' : '200')
  await page.goto('/upload-example')
  await page.route(
    '/example.js',
    (r) => r.fulfill({ path: join(cwd, 'web/Browser.js'), contentType: 'text/javascript' }),
    {
      times: 1,
    },
  )
  await page.addScriptTag({ type: 'module', url: '/example.js' })
  await page.locator('input').setInputFiles(input)
  if (refused) {
    await expect(page.locator('output')).toContainText(/limit|managed|bound|resize|codec/i)
    await expect(page.locator('output a')).toHaveCount(0)
    return
  }
  await expect(page.locator('output a')).toHaveCount(3, { timeout: 30000 })
  const images = await page.locator('output a').evaluateAll(async (links) => {
    const result = []
    for (const link of links) {
      const blob = await (await fetch(link.getAttribute('href') ?? '')).blob()
      result.push(
        await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
          reader.onerror = reject
          reader.readAsDataURL(blob)
        }),
      )
    }
    return result
  })
  for (const [i, key] of ['small', 'medium', 'large'].entries()) {
    const bytes = readFileSync(join(cwd, `${key}.${choice.format}`))
    expect(await sharp(bytes).metadata()).toMatchObject({
      format: choice.format === 'avif' ? 'heif' : choice.format,
      width: [320, 600, 600][i],
    })
    expect(readFileSync(join(cwd, `stored-${key}`)).equals(bytes)).toBe(true)
    expect(readFileSync(join(cwd, `worker-${key}`)).equals(bytes)).toBe(true)
    expect(images[i]).toBe(bytes.toString('base64'))
  }
}

export async function checkPrograms(page: Page, heic: boolean, format: Settings['format']) {
  const dir = mkdtempSync(join(tmpdir(), 'upload-'))
  const browser = await page.context().newPage()
  try {
    install(dir)
    const input = resolve(
      'docs-astro/public/demo-data/upload',
      heic ? 'galaxy.heic' : 'sideways.jpg',
    )
    await browser.route('/upload-example', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<input type="file"><output></output>' }),
    )
    await page.goto('/image-upload-test/')
    await page.locator('#pick').setInputFiles(input)
    if (heic) await page.locator('#allow').click()
    await expect(page.locator('#outputs a')).toHaveCount(2)
    await page.locator('[name=format]').selectOption(format)
    for (const metadata of ['none', 'basic'] as const) {
      await page.locator('[name=metadata]').selectOption(metadata)
      for (const limit of [0, 128]) {
        await page.locator('[name=limit]').selectOption(String(limit))
        await expect(page.locator('#progress')).toBeHidden()
        await expect(page.locator('#failure')).toBeEmpty()
        const refused = await page.locator('#targetNote').isVisible()
        if (refused) {
          expect(limit).toBe(128)
          await expect(page.locator('#targetNote')).toContainText('No copies')
        } else await expect(page.locator('#outputs a')).toHaveCount(2)
        const sources = new Map<Host, string>()
        for (const host of hosts) {
          await page.getByRole('button', { name: host, exact: true }).press('Enter')
          sources.set(host, await page.locator('#snippet').innerText())
        }
        await run(
          dir,
          browser,
          input,
          { ...defaults, format, metadata, limit, heic },
          refused,
          sources,
        )
      }
    }
  } finally {
    await browser.close()
    rmSync(dir, { force: true, recursive: true })
  }
}
