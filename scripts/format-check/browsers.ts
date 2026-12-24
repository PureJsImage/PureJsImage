import { randomUUID } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { build, stop } from 'esbuild'
import { chromium, firefox, webkit } from 'playwright'

export interface Input {
  path: string
  hashes: string[]
  code: string
  error: string
}
export const message = (e: unknown) => (e instanceof Error ? e.message.slice(0, 300) : String(e))
export async function browsers(name: string, files: Input[], jobs: number) {
  const result = await build({
    stdin: {
      contents: `
 import {formats} from './scripts/format-check/formats.ts'
 import {scan} from './scripts/format-check/pixels.ts'
 window.check=async url=>scan(new Uint8Array(await (await fetch(url)).arrayBuffer()),formats[${JSON.stringify(name)}].read)
 `,
      resolveDir: process.cwd(),
    },
    platform: 'browser',
    bundle: true,
    write: false,
    external: ['node:*', '../../tests/helpers/pdf.ts'],
  })
  await stop()
  const base = `/${randomUUID()}/`
  const server = createServer((req, res) => {
    const path = req.url ?? ''
    if (path === base) return res.end('<!doctype html><script src="bundle"></script>')
    if (path === `${base}bundle`) {
      res.setHeader('Content-Type', 'text/javascript')
      return res.end(result.outputFiles[0]?.contents)
    }
    const file = path.startsWith(base) ? files[Number(path.slice(base.length))] : undefined
    if (!file) {
      res.writeHead(404)
      return res.end()
    }
    return createReadStream(file.path)
      .on('error', () => res.destroy())
      .pipe(res)
  })
  await new Promise<void>((resolve, reject) =>
    server.on('error', reject).listen(0, '127.0.0.1', resolve),
  )
  const results: Record<string, { matched: number; pixels: number; errors: string[] }> = {}
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Cannot find local browser port')
    const url = `http://127.0.0.1:${address.port}${base}`
    for (const engine of [chromium, firefox, webkit]) {
      const row = { matched: 0, pixels: 0, errors: [] as string[] }
      results[engine.name()] = row
      try {
        const browser = await engine.launch(
          engine === chromium &&
            !existsSync(engine.executablePath()) &&
            existsSync('/usr/bin/google-chrome')
            ? { executablePath: '/usr/bin/google-chrome' }
            : {},
        )
        try {
          let next = 0
          await Promise.all(
            Array.from({ length: Math.min(jobs, files.length) }, async () => {
              let page = await browser.newPage()
              await page.goto(url)
              for (let i = next++; i < files.length; i = next++) {
                const file = files[i]
                if (!file) continue
                if (page.isClosed()) {
                  page = await browser.newPage()
                  await page.goto(url)
                }
                const timer = setTimeout(() => void page.close().catch(() => {}), 90000)
                try {
                  const observed: unknown = await page.evaluate(`window.check("${i}")`)
                  const expected = { hashes: file.hashes, error: file.error, code: file.code }
                  if (JSON.stringify(observed) !== JSON.stringify(expected))
                    row.errors.push(
                      `${file.path} different output ${JSON.stringify(observed).slice(-220)}`,
                    )
                  else {
                    row.matched++
                    if (file.hashes.length) row.pixels++
                  }
                } catch (e) {
                  row.errors.push(`${file.path} ${message(e)}`)
                } finally {
                  clearTimeout(timer)
                }
              }
            }),
          )
        } finally {
          await browser.close()
        }
      } catch (e) {
        row.errors.push(message(e))
      }
      console.error(engine.name(), row.matched, 'of', files.length)
    }
  } finally {
    server.closeAllConnections()
    server.close()
  }
  return results
}
