export const hosts = ['Browser', 'Node.js', 'Lambda', 'Worker'] as const
export type Host = (typeof hosts)[number]
export interface Settings {
  format: 'webp' | 'jpeg' | 'avif'
  quality: number
  limit: number
  metadata: 'none' | 'basic'
  heic: boolean
  svg?: boolean
  partial?: boolean
  frame?: number
}
export const defaults: Settings = {
  format: 'webp',
  quality: 78,
  limit: 0,
  metadata: 'none',
  heic: false,
}
export const maxFile = 32 * 1024 ** 2
export function job(s: Settings) {
  const recipe = (width: number) => ({
    format: s.format,
    width,
    ...(s.quality === (s.format === 'avif' ? 72 : 80) ? {} : { quality: s.quality }),
    ...(s.frame === undefined ? {} : { frame: s.frame }),
    ...(s.partial ? { tolerantDecoding: 'partial' as const } : {}),
    metadata: s.metadata,
    color: 'srgb' as const,
  })
  return {
    recipes: { small: recipe(320), medium: recipe(800), large: recipe(1600) },
    options: {
      limits: { maxInputBytes: maxFile, maxPixels: 32000000, maxDecodedBytes: 160000000 },
      describe: true,
      verify: true,
      ...(s.limit ? { maxManagedBytes: s.limit * 1024 ** 2 } : {}),
    },
  }
}
