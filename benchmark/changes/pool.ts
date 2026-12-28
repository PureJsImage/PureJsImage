// The photos that the pairs are made from. They stay where they are, and no file of them is copied into git.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
/** https://github.com/imazen/codec-corpus. Its LICENSE file lists the license of each folder. */
export const corpus = resolve(process.env.CHANGES_CORPUS ?? join(root, '../../codec-corpus'))
/** Pairs of pictures that look alike and are not the same. See benchmark/image-relations/check/sources.json. */
const twins = resolve(process.env.CHANGES_TWINS ?? join(root, '../incoming/match'))

const folders = {
  photos: [
    'clic2025/training',
    'clic2025/final-test',
    'CID22/CID22-512/training',
    'gb82',
    'kadid10k',
  ],
  screens: ['gb82-sc', 'qoi-benchmark/screenshot_web'],
} as const

export type Half = 'seen' | 'unseen'
/** The two halves share no picture. */
const inHalf = (name: string, half: Half) =>
  (createHash('sha256').update(name).digest()[0] ?? 0) % 2 === (half === 'seen' ? 0 : 1)

export function pool(kind: keyof typeof folders, half: Half): string[] {
  const files = folders[kind].flatMap((folder) => {
    const path = join(corpus, folder)
    if (!existsSync(path))
      throw new Error(`${path} is missing. Set CHANGES_CORPUS to a copy of imazen/codec-corpus.`)
    return readdirSync(path)
      .filter((name) => name.endsWith('.png'))
      .sort()
      .map((name) => join(path, name))
  })
  return files.filter((file) => inHalf(basename(file), half))
}

/** Two photos of one series, or two photos of one painting. */
export function twinPairs(half: Half): [string, string][] {
  if (!existsSync(twins)) return []
  const names = readdirSync(twins).sort()
  const pairs: [string, string][] = []
  const groups = new Map<string, string[]>()
  for (const name of names) {
    const group = /^(look\d+|g\d+)-.*\.jpg$/.exec(name)?.[1]
    if (group) groups.set(group, [...(groups.get(group) ?? []), name])
  }
  for (const [group, [first, second]] of groups)
    if (first && second && inHalf(group, half))
      pairs.push([join(twins, first), join(twins, second)])
  return pairs
}
