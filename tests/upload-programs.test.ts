import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { hosts } from '../docs-astro/src/scripts/upload-worker/settings.ts'
import { pictureFor, runPrograms, savePrograms, uploads } from './helpers/upload-programs.ts'

const choices = (['none', 'basic'] as const).flatMap((metadata) =>
  [0, 128].map((limit) => ({ metadata, limit })),
)

// browser-tests/upload-programs.pw.ts checks that the page shows these programs in each browser.
for (const upload of uploads)
  it(`runs the ${upload.format} programs for ${upload.kind} in Node.js, Lambda and a Worker`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'upload-programs-'))
    try {
      const input = pictureFor(upload.kind, dir)
      const saved = savePrograms(dir, upload, choices)
      const folders = saved.map(({ folder }) => folder)
      await Promise.all(
        (['Node.js', 'Lambda', 'Worker'] as const).map((host) =>
          runPrograms(dir, host, input, folders),
        ),
      )
      for (const { folder, settings } of saved) {
        const read = (name: string) => readFileSync(join(folder, name))
        for (const host of hosts) {
          const text = read(`${host}.mjs`).toString()
          expect(text).not.toContain('\n\n\n')
          expect(text.slice(0, 750)).toContain(
            `return convertMany(${settings.svg ? 'pixels' : 'input'}, recipes, options)`,
          )
        }
        const errors = ['Node.js', 'Lambda', 'Worker'].map((host) =>
          existsSync(join(folder, `${host}-error`)) ? read(`${host}-error`).toString() : '',
        )
        // Only the plain JPEG programs for WebP and JPEG fit in 128 MiB.
        const refused =
          settings.limit === 128 && (settings.format === 'avif' || !/jpeg|cut/u.test(upload.kind))
        expect(errors).toEqual(
          refused ? ['UNSUPPORTED_OPERATION', 'UNSUPPORTED_OPERATION', '422'] : ['', '', ''],
        )
        if (refused) {
          expect(existsSync(join(folder, `small.${settings.format}`))).toBe(false)
          continue
        }
        for (const name of ['small', 'medium', 'large']) {
          const bytes = read(`${name}.${settings.format}`)
          expect(await sharp(bytes).metadata()).toMatchObject({
            format: settings.format === 'avif' ? 'heif' : settings.format,
            width: name === 'small' ? 320 : settings.partial ? 720 : 600,
          })
          expect(read(`Lambda-${name}`).equals(bytes)).toBe(true)
          expect(read(`Worker-${name}`).equals(bytes)).toBe(true)
        }
      }
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })
