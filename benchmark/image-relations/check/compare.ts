import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'
import sharp from 'sharp'
import { convert, ImageError, openImage } from '../../../src/index.ts'
import { seed } from '../pairs.ts'
import { type Box, decoded, encoder } from './draw.ts'
import { type Change, changed, pageEdits, photoEdits, screenEdits } from './edits.ts'
import { type Inputs, isHeld, pictures } from './inputs.ts'
import { random } from './random.ts'
import { firstScan, randomLook, seen } from './scans.ts'
import { type Answer, scorePlaces, scoreSmall } from './score.ts'
import { jpeg, png, saved, savedAgain, small, smallEdits } from './small-edits.ts'
import type { Result, Task } from './task.ts'

/** Scanned pages, read from the PDF as a picture. */
const pages: readonly (readonly [string, readonly number[]])[] = [
  ['usgs-b1', [5, 30]],
  ['usgs-b10', [20]],
  ['usgs-b1500', [20]],
  ['usgs-b2', [4]],
  ['usgs-b500', [15, 40]],
  ['papuan-i', [45]],
  ['papuan-ii', [50]],
  ['nasa-ntrs-rotated-scan', [3, 8]],
  ['nist-fips-81-scan', [12]],
]

type Table = Awaited<ReturnType<ReturnType<ReturnType<typeof openImage>['compare']>['table']>>
/** The changed places, in pixels of the picture that has the names given. */
const placesOf = (table: Table, names: readonly [string, string, string, string]): Box[] =>
  table
    .rows()
    .slice(1)
    .map((row) => {
      const [x, y, width, height] = names.map((name) => Number(row[name]))
      if (![x, y, width, height].every(Number.isFinite))
        throw new Error(`The table of compare has no ${names.join(', ')}`)
      return { x: Number(x), y: Number(y), width: Number(width), height: Number(height) }
    })
const own = ['x', 'y', 'width', 'height'] as const
const other = ['withX', 'withY', 'withWidth', 'withHeight'] as const
const text = ({ x, y, width, height }: Box) =>
  [x, y, width, height].map((v) => Math.round(v)).join()

function answer(
  row: string,
  id: string,
  held: boolean,
  changes: readonly (Box & { readonly name: string })[],
  score: { found: boolean[]; wrong: readonly Box[] },
): Answer {
  const { found, wrong } = score
  const missed = changes.filter((_, i) => !found[i])
  const detail = [
    ...missed.map((change) => `missed ${change.name} at ${text(change)}`),
    ...wrong.map((place) => `wrong place at ${text(place)}`),
  ].join('; ')
  const base = { id, held, wrong: wrong.length, ...(detail ? { detail } : {}) }
  return changes.length
    ? {
        ...base,
        row: `${row}: changes`,
        asked: changes.length,
        right: found.length - missed.length,
      }
    : { ...base, row: `${row}: nothing changed`, asked: 1, right: wrong.length ? 0 : 1 }
}

/** A pair that `compare` could not line up. It found nothing, and it said so. */
const refused = (row: string, id: string, held: boolean, changes: number, message: string) => ({
  row: `${row}: ${changes ? 'changes' : 'nothing changed'}`,
  id,
  held,
  asked: changes || 1,
  right: 0,
  wrong: 0,
  detail: message,
})

/** Pairs of a page, a photo or a screenshot with a second version that differs everywhere. */
async function scanned(name: string, kind: 'page' | 'photo' | 'screen', load: () => Sharp) {
  const answers: Answer[] = []
  const hash = createHash('sha256')
  const picture = await decoded(load())
  const page = kind === 'page'
  const held = isHeld(page ? name.replace(/ page.*/, '') : name)
  const edits = page ? pageEdits : kind === 'photo' ? photoEdits : screenEdits
  for (let i = 0; i < 3; i++) {
    const numbers = random(seed(`${name} ${i}`))
    const scan = page || (kind === 'photo' ? i === 2 : i === 1)
    const made =
      i === 1
        ? { picture, changes: [] as Change[] }
        : changed(picture, edits, page ? 9 : 5, numbers, page)
    const look = randomLook(numbers, scan)
    const before = page && i !== 1 ? seen(picture, firstScan(look), numbers, page) : picture
    const after = seen(made.picture, look, numbers, page)
    const quality = numbers.whole(55, 93)
    const first = await (i === 1
      ? encoder(before).jpeg({ quality: 92 })
      : encoder(before).png({ compressionLevel: 3 })
    ).toBuffer()
    const encoded = look.gray ? encoder(after).greyscale() : encoder(after)
    const second = await (numbers.next() < 0.25
      ? encoded.webp({ quality })
      : encoded.jpeg({ quality })
    ).toBuffer()
    hash.update(first).update(second)
    const swap = numbers.next() < 0.5
    // Without `align` for some pairs of equal size, as a caller would do.
    const align = scan || look.scale !== 1 || numbers.next() < 0.5
    const row = page ? 'compare, scans of a page' : 'compare, scans and edits of other pictures'
    const id = `${name} ${i + 1}`
    const changes = made.changes.map((change) => ({ ...change, name: change.kind }))
    try {
      const table = await openImage(swap ? first : second)
        .compare({ with: swap ? second : first, ...(align ? { align: 'auto' } : {}) })
        .table()
      const places = placesOf(table, swap || !align ? own : other)
      answers.push(answer(row, id, held, changes, scorePlaces(changes, places)))
    } catch (error) {
      if (!(error instanceof ImageError)) throw error
      answers.push(refused(row, id, held, changes.length, error.message))
    }
  }
  return { answers, digest: hash.digest('hex') }
}
type Sharp = ReturnType<typeof sharp>

/** Pictures of 384 by 288 with five small changes each, saved in ten ways. */
async function compressed(file: string, source: number, clean: boolean): Promise<Result> {
  const answers: Answer[] = []
  const hash = createHash('sha256')
  const name = basename(file, '.png')
  const row = clean ? 'compare, clean screenshots' : 'compare, saved again'
  const original = await small(file)
  for (const [variant, way] of saved.entries()) {
    const { before, after, edits } = smallEdits(original, source, variant)
    const first = await png(before)
    for (const isChanged of [false, true]) {
      const data = isChanged ? after : before
      const second = await (clean
        ? isChanged
          ? png(data)
          : jpeg(data, 50 + 5 * variant)
        : savedAgain(data, way))
      hash.update(first).update(second)
      const table = await openImage(first).compare({ with: second, align: 'auto' }).table()
      const changes = isChanged ? edits : []
      const id = `${name} ${clean ? variant + 1 : way.join(' ')}`
      const score = scoreSmall(changes, placesOf(table, own))
      answers.push(answer(row, id, isHeld(basename(file)), changes, score))
    }
  }
  return { answers, digest: hash.digest('hex') }
}

const longest = 1500
export function compareTasks(inputs: Inputs): Task[] {
  const { photos, screens, web } = pictures(inputs)
  const inside = (file: string | Buffer) =>
    sharp(file).resize(longest, longest, { fit: 'inside', withoutEnlargement: true })
  const books = pages.flatMap(([book, numbers]) =>
    numbers.map((page) => ({
      id: `compare/${book} page ${page}`,
      cost: 20,
      run: async () => {
        const file = join(inputs.files, 'pdf', `${book}.pdf`)
        const { bytes } = await convert(file, { page, format: 'png' })
        return scanned(`${book} page ${page}`, 'page', () => inside(Buffer.from(bytes)))
      },
    })),
  )
  const scenes = [
    ...photos.slice(30, 38).map((file) => ({ file, kind: 'photo' as const })),
    ...[...screens.slice(5, 8), ...web.slice(5, 8)].map((file) => ({
      file,
      kind: 'screen' as const,
    })),
  ].map(({ file, kind }) => ({
    id: `compare/${kind} ${basename(file)}`,
    cost: 10,
    run: () =>
      scanned(basename(file), kind, () =>
        // The top of a long page. A copy of all of it would have letters of 1 pixel.
        kind === 'photo'
          ? sharp(file).resize(1100, 1100, { fit: 'inside', withoutEnlargement: true })
          : sharp(file).resize(1100, 1100, { position: 'top', withoutEnlargement: true }),
      ),
  }))
  const again = [...screens.slice(5), ...web.slice(0, 5), ...photos.slice(20, 30)]
  return [
    ...books,
    ...scenes,
    ...again.map((file, i) => ({
      id: `compare/saved again ${basename(file)}`,
      cost: 5,
      run: () => compressed(file, i, false),
    })),
    ...web.slice(4).map((file, i) => ({
      id: `compare/clean ${basename(file)}`,
      cost: 5,
      run: () => compressed(file, i, true),
    })),
  ]
}
