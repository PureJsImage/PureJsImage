import { createHash } from 'node:crypto'
import { globSync, readFileSync, statSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { message } from './browsers.ts'
import type { Format } from './formats.ts'
import { Oracle } from './oracle.ts'
import { checkRegions, scan } from './pixels.ts'

export function paths(dirs: string[], format: Format) {
  const files: string[] = []
  for (const cwd of dirs) {
    if (!statSync(cwd).isDirectory()) throw Error('Choose a directory with --files')
    for (const f of globSync('**/*', { cwd, withFileTypes: true })) {
      if (f.isFile() && format.extensions.includes(extname(f.name).toLowerCase().slice(1)))
        files.push(resolve(f.parentPath, f.name))
    }
  }
  return files.sort()
}

export async function writerName(format: Format, oracle: Oracle) {
  const value = await format.writer(oracle)
  return (
    value
      .split(/\s+(?:v(?:er(?:sion)?)?\.?\s*)?\d/iu)[0]
      ?.trim()
      .slice(0, 120) ?? ''
  )
}

export async function examine(path: string, format: Format) {
  const bytes = readFileSync(path)
  const oracle = new Oracle(path, bytes)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  let regions = 0,
    writer = '',
    writerError = ''
  const differences: string[] = [],
    regionErrors: string[] = []
  try {
    writer = await writerName(format, oracle)
  } catch (e) {
    writerError = message(e)
  }
  try {
    await format.compare(oracle)
  } catch (e) {
    differences.push(message(e))
  }
  const result = await scan(bytes, format.read, async (p, data) => {
    try {
      await checkRegions(p, data)
      regions += 5
    } catch (e) {
      regionErrors.push(message(e))
    }
    if (!p.level && oracle.compare) {
      try {
        await oracle.compare(p, data)
      } catch (e) {
        differences.push(message(e))
      }
    }
  })
  const missing =
    result.code === 'UNSUPPORTED_OPERATION' &&
    format.missing.test(result.error) &&
    !result.hashes.length
  const opened =
    !result.code &&
    (result.hashes.length > 0 ||
      oracle.results.some((c) => c.name === format.emptyInventory && c.pass))
  return {
    path,
    sha256,
    writer,
    writerError,
    ...result,
    opened,
    missing,
    regions,
    regionErrors,
    comparisons: oracle.results,
    differences,
  }
}
export type FileResult = Awaited<ReturnType<typeof examine>>
