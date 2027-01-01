import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect as check, test } from '@playwright/test'
import { build } from 'esbuild'
import { exampleCode } from '../docs-astro/src/scripts/upload-worker/program.ts'
import { hosts } from '../docs-astro/src/scripts/upload-worker/settings.ts'
import { pictureFor, runPrograms, savePrograms, uploads } from '../tests/helpers/upload-programs.ts'

// Most checks wait for a conversion. WebKit can need more than five seconds on a busy CI machine.
const expect = check.configure({ timeout: 30000 })

// tests/upload-programs.test.ts runs the programs for every pair of these choices in Node.js. The
// two pairs here use each choice once, because a browser cannot change how they combine.
const choices = [
  { metadata: 'none', limit: 0 },
  { metadata: 'basic', limit: 128 },
] as const

for (const upload of uploads)
  test(`packed programs with ${upload.kind} input and ${upload.format} output`, async ({
    page,
    context,
  }) => {
    const dir = mkdtempSync(join(tmpdir(), 'upload-programs-'))
    try {
      const input = pictureFor(upload.kind, dir)
      const saved = savePrograms(dir, upload, choices)
      const folders = saved.map(({ folder }) => folder)
      await page.goto('/image-upload-test/')
      await page.locator('#pick').setInputFiles(input)
      if (upload.kind === 'cut') await page.locator('#recover').click()
      if (upload.kind === 'heic') await page.locator('#allow').click()
      await expect(page.locator('#outputs a')).toHaveCount(2)
      await page.locator('[name=format]').selectOption(upload.format)
      const refusals: boolean[] = []
      for (const { settings } of saved) {
        await page.locator('[name=metadata]').selectOption(settings.metadata)
        await page.locator('[name=limit]').selectOption(String(settings.limit))
        await expect(page.locator('#progress')).toBeHidden()
        await expect(page.locator('#failure')).toBeEmpty()
        const refused = await page.locator('#targetNote').isVisible()
        if (refused) await expect(page.locator('#targetNote')).toContainText('No copies')
        else await expect(page.locator('#outputs a')).toHaveCount(2)
        refusals.push(refused)
        for (const host of hosts) {
          await page.getByRole('button', { name: host, exact: true }).press('Enter')
          expect(await page.locator('#snippet').innerText()).toBe(exampleCode(settings, host))
        }
      }
      await page.close()

      await runPrograms(dir, 'Node.js', input, folders)
      const { metafile } = await build({
        absWorkingDir: dir,
        entryPoints: folders.map((folder) => join(folder, 'Browser.mjs')),
        outdir: 'web',
        outbase: dir,
        bundle: true,
        format: 'esm',
        platform: 'browser',
        metafile: true,
      })
      expect(
        Object.keys(metafile.inputs).some((file) => file.endsWith('dist/convert/index.js')),
      ).toBe(true)
      const example = await context.newPage()
      await example.route('/upload-example', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<input type="file"><output></output>' }),
      )
      for (const [index, { folder, settings }] of saved.entries()) {
        const script = `/example-${index}.js`
        await example.route(script, (route) =>
          route.fulfill({
            path: join(dir, 'web', String(index), 'Browser.js'),
            contentType: 'text/javascript',
          }),
        )
        await example.goto('/upload-example')
        await example.addScriptTag({ type: 'module', url: script })
        await example.locator('input').setInputFiles(input)
        const links = example.locator('output a')
        if (refusals[index]) {
          expect(settings.limit).toBe(128)
          expect(readFileSync(join(folder, 'Node.js-error'), 'utf8')).toBe('UNSUPPORTED_OPERATION')
          await expect(example.locator('output')).toContainText(/limit|managed|bound|resize|codec/i)
          await expect(links).toHaveCount(0)
          continue
        }
        await expect(links).toHaveCount(3)
        const images = await links.evaluateAll((list) =>
          Promise.all(
            list.map(async (link) => {
              const reply = await fetch(link.getAttribute('href') ?? '')
              return Array.from(new Uint8Array(await reply.arrayBuffer()))
            }),
          ),
        )
        // The Node.js test checks the size and format of the same files.
        for (const [i, name] of ['small', 'medium', 'large'].entries())
          expect(
            Buffer.from(images[i] ?? []).equals(
              readFileSync(join(folder, `${name}.${settings.format}`)),
            ),
          ).toBe(true)
      }
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })
