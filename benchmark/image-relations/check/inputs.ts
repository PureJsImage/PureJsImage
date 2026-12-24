import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seed } from '../pairs.ts'
import pinned from './sources.json' with { type: 'json' }

export const repository = fileURLToPath(new URL('../../../', import.meta.url))

/** The two folders that hold the pictures. */
export interface Inputs {
  /** A checkout of the pinned commit of codec-corpus. */
  readonly corpus: string
  /** The files of `sources.json`. */
  readonly files: string
}
export const defaultInputs: Inputs = {
  corpus: join(repository, '.tmp/image-relations/codec-corpus'),
  files: join(repository, '.tmp/image-relations/files'),
}
export { pinned }

/** One third of the sources, by a hash of the name. `measure.ts` holds out the same pictures. */
export const isHeld = (name: string) => seed(name) % 3 === 0

const list = (corpus: string, folder: string) =>
  readdirSync(join(corpus, folder))
    .sort()
    .filter((file) => file.endsWith('.png'))
    .map((file) => join(corpus, folder, file))

export function pictures({ corpus }: Inputs) {
  const small = [
    ...list(corpus, 'CID22/CID22-512/training'),
    ...list(corpus, 'CID22/CID22-512/validation'),
  ]
  return {
    photos: [...list(corpus, 'clic2025/final-test'), ...list(corpus, 'clic2025/training')],
    screens: list(corpus, 'gb82-sc'),
    web: list(corpus, 'qoi-benchmark/screenshot_web'),
    small,
    others: [...list(corpus, 'kadid10k'), ...list(corpus, 'gb82')],
  }
}

/** One hash for the names and bytes of all pictures from codec-corpus. */
export function corpusHash(inputs: Inputs) {
  const all = Object.values(pictures(inputs)).flat().sort()
  const hash = createHash('sha256')
  for (const file of all) {
    const digest = createHash('sha256').update(readFileSync(file)).digest('hex')
    hash.update(`${relative(inputs.corpus, file)} ${digest}\n`)
  }
  return { files: all.length, sha256: hash.digest('hex') }
}

/** What is wrong with the inputs. Every number is about the pinned bytes, so nothing is skipped. */
export function wrongInputs(inputs: Inputs): string[] {
  const { commit, files, sha256 } = pinned.codecCorpus
  const wrong: string[] = []
  if (!existsSync(join(inputs.corpus, 'CID22'))) wrong.push(`${inputs.corpus} has no codec-corpus.`)
  else {
    const found = corpusHash(inputs)
    if (found.files !== files || found.sha256 !== sha256)
      wrong.push(`The pictures in ${inputs.corpus} are not those of commit ${commit}.`)
  }
  for (const entry of pinned.files) {
    const path = join(inputs.files, entry.file)
    let bytes: Uint8Array
    try {
      bytes = readFileSync(path)
    } catch {
      wrong.push(`${path} is missing or cannot be read.`)
      continue
    }
    if (
      bytes.length !== entry.bytes ||
      createHash('sha256').update(bytes).digest('hex') !== entry.sha256
    )
      wrong.push(`${path} has other bytes than the file in sources.json.`)
  }
  return wrong
}
