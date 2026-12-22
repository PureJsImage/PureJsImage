import { globSync } from 'node:fs'

export type ExportTarget = string | null | { readonly [condition: string]: ExportTarget }
export type PackageExports = Readonly<Record<string, ExportTarget>>

const isTarget = (value: unknown): value is ExportTarget =>
  value === null ||
  typeof value === 'string' ||
  (typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(isTarget))

export const isExports = (value: unknown): value is PackageExports =>
  typeof value === 'object' && value !== null && isTarget(value)

/** The Node.js rules for conditions: the first matching key that leads to a file or to null. */
const pick = (target: ExportTarget, conditions: ReadonlySet<string>): string | null | undefined => {
  if (target === null || typeof target === 'string') return target
  for (const [condition, next] of Object.entries(target)) {
    if (condition !== 'default' && !conditions.has(condition)) continue
    const found = pick(next, conditions)
    if (found !== undefined) return found
  }
  return undefined
}

/** Find the file behind an import path such as `./codecs/jpeg`, or undefined when it is private. */
export function resolveExport(
  exports: PackageExports,
  path: string,
  conditions: readonly string[] = [],
): string | undefined {
  const active = new Set(conditions)
  const exact = path.includes('*') ? undefined : exports[path]
  if (exact !== undefined) return pick(exact, active) ?? undefined
  let best = ''
  for (const key of Object.keys(exports)) {
    const star = key.indexOf('*')
    if (star < 0 || path.length < key.length) continue
    if (!path.startsWith(key.slice(0, star)) || !path.endsWith(key.slice(star + 1))) continue
    const bestStar = best.indexOf('*')
    if (star > bestStar || (star === bestStar && key.length > best.length)) best = key
  }
  if (!best) return undefined
  const star = best.indexOf('*')
  const name = path.slice(star, path.length - (best.length - star - 1))
  return pick(exports[best] ?? null, active)?.replaceAll('*', name)
}

/** Every import path that leads to a file. `files` are paths such as `./dist/index.js`. */
export function publicPaths(exports: PackageExports, files: ReadonlySet<string>): string[] {
  const found = new Set<string>()
  for (const [key, target] of Object.entries(exports)) {
    const file = pick(target, new Set())
    if (!file) continue
    if (!key.includes('*')) {
      found.add(key)
      continue
    }
    const [start = '', end = ''] = file.split('*')
    for (const candidate of files) {
      if (!candidate.startsWith(start) || !candidate.endsWith(end)) continue
      const path = key.replaceAll('*', candidate.slice(start.length, candidate.length - end.length))
      if (files.has(resolveExport(exports, path) ?? '')) found.add(path)
    }
  }
  return [...found]
}

/** The JavaScript files that `npm run build` writes to dist, without needing a build. */
export const builtFiles = (): ReadonlySet<string> =>
  new Set(
    globSync('src/**/*.ts').map(
      (path) => `./dist/${path.replaceAll('\\', '/').slice('src/'.length, -'.ts'.length)}.js`,
    ),
  )

/** True when the path, such as `purejsimage/codecs/jpeg`, can be imported by users. */
export function isPublic(exports: PackageExports, specifier: string): boolean {
  return builtFiles().has(resolveExport(exports, specifier.replace('purejsimage', '.')) ?? '')
}
