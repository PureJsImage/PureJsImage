// node benchmark/evidence/limits.ts [--shard I/N] [--compare FILE] : tries the check of the pictures with true pictures and with pictures of the
// places near them. Run it after a change of `compare.ts`. Every true picture has to pass, whatever program drew it.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { build, closeBrowser } from './build.ts'
import type * as Compare from './compare.ts'
import { ids } from './tasks.ts'
import { type Box, isData, type PagePlace, type Truth } from './truth.ts'

const option = (name: string) => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
const [shard = 0, shards = 1] = (option('--shard') ?? '0/1').split('/').map(Number)
const compare: typeof Compare = await import(
  resolve(option('--compare') ?? join(import.meta.dirname, 'compare.ts'))
)
const work = mkdtempSync(join(tmpdir(), 'limits-'))

type Program = 'poppler' | 'cairo' | 'ghostscript'
const programs: readonly Program[] = ['poppler', 'cairo', 'ghostscript']
const drawn = new Map<string, string>()
function page(program: Program, file: string, number: number, dpi: number) {
  const key = createHash('sha256')
    .update(`${program} ${file} ${number} ${dpi}`)
    .digest('hex')
    .slice(0, 16)
  const out = join(work, `${key}.png`)
  if (drawn.has(key)) return out
  const at = [
    '-r',
    `${dpi}`,
    '-f',
    `${number}`,
    '-l',
    `${number}`,
    '-singlefile',
    '-png',
    file,
    out.slice(0, -4),
  ]
  if (program === 'poppler') execFileSync('pdftoppm', at)
  else if (program === 'cairo') execFileSync('pdftocairo', at)
  else
    execFileSync('gs', [
      ...[
        '-q',
        '-dSAFER',
        '-dBATCH',
        '-dNOPAUSE',
        '-dMaxBitmap=500000000',
        '-sDEVICE=png16m',
        '-dTextAlphaBits=4',
        '-dGraphicsAlphaBits=4',
      ],
      ...[`-r${dpi}`, `-dFirstPage=${number}`, `-dLastPage=${number}`, `-sOutputFile=${out}`, file],
    ])
  drawn.set(key, out)
  return out
}
/** Cuts a box out of a drawn page, as an agent does. undefined when it lies outside of the page or is too small to read. */
async function cut(from: string, box: Box, name: string) {
  const { width, height } = await sharp(from).metadata()
  const [left, top] = [Math.round(box[0] * width), Math.round(box[1] * height)]
  const size = {
    width: Math.round(box[2] * width) - left,
    height: Math.round(box[3] * height) - top,
  }
  if (left < 0 || top < 0 || left + size.width > width || top + size.height > height)
    return undefined
  if (Math.max(size.width, size.height) < 24 || Math.min(size.width, size.height) < 10)
    return undefined
  const out = join(work, `${name}.png`)
  await sharp(from)
    .extract({ left, top, ...size })
    .png()
    .toFile(out)
  return out
}

/** The paper between the two drawn lines above and below a box, without the lines, as one who cuts a row of a table takes it. */
async function betweenLines(from: string, box: Box): Promise<Box | undefined> {
  const { data, info } = await sharp(from).greyscale().raw().toBuffer({ resolveWithObject: true })
  const [left, right] = [Math.ceil(0.08 * info.width), Math.floor(0.92 * info.width)]
  const line = (y: number) => {
    let dark = 0
    for (let x = left; x < right; x++) if ((data[y * info.width + x] ?? 255) < 200) dark++
    return dark > 0.6 * (right - left)
  }
  const most = 0.03 * info.height
  let top = Math.floor(box[1] * info.height)
  let bottom = Math.ceil(box[3] * info.height)
  const [first, last] = [top - most, bottom + most]
  while (top > first && !line(top - 1)) top--
  while (bottom < last && !line(bottom)) bottom++
  if (top <= first || bottom >= last) return undefined
  return [left / info.width, top / info.height, right / info.width, bottom / info.height]
}

const inPoints = (points: number, side: number) => points / side
const ways: Readonly<Record<string, (box: Box, width: number, height: number) => Box>> = {
  close: ([l, t, r, b], w, h) => [
    l - inPoints(2, w),
    t - inPoints(2, h),
    r + inPoints(2, w),
    b + inPoints(2, h),
  ],
  loose: ([l, t, r, b], w, h) => [
    l - inPoints(12, w),
    t - inPoints(6, h),
    r + inPoints(12, w),
    b + inPoints(6, h),
  ],
  // From the name of the row to the value.
  name: ([, t, r, b], w, h) => [
    inPoints(50, w),
    t - inPoints(4, h),
    r + inPoints(6, w),
    b + inPoints(4, h),
  ],
  // The whole row, with a lot of empty paper and often with lines of the table.
  row: ([, t, , b], w, h) => [
    inPoints(45, w),
    t - inPoints(6, h),
    1 - inPoints(45, w),
    b + inPoints(6, h),
  ],
  part: ([l, t, , b], _w, h) => [
    Math.max(0, l - 0.25),
    t - inPoints(7, h),
    Math.min(1, l + 0.4),
    b + inPoints(7, h),
  ],
}
const dpis = [72, 96, 110, 150, 200, 300]

const counts = { true: 0, refused: 0, near: 0, passed: 0 }
const lowest = { like: 1, inside: 1 }
const places: {
  readonly task: string
  readonly files: string
  readonly truth: Truth
  readonly place: PagePlace
}[] = []
for (const task of ids) {
  const { files, truth } = await build(task, true)
  const own = truth.values
    .flatMap((value) => value.places)
    .filter(
      (place): place is PagePlace => !isData(place) && place.page !== undefined && !place.whole,
    )
  // A few places of each file are enough, spread over its values.
  const step = Math.max(1, Math.floor(own.length / 14))
  for (const place of own.filter((_, i) => i % step === 0))
    places.push({ task, files, truth, place })
}
try {
  for (const [n, { task, files, truth, place }] of places.entries()) {
    if (n % shards !== shard) continue
    const file = join(files, place.file)
    const size = await compare.sizeOf(file, place.page)
    if (!size) throw new Error(`${file} has no page ${place.page}`)
    const rivals = truth.values
      .flatMap((value) => value.places)
      .filter(
        (one): one is PagePlace =>
          !isData(one) &&
          `${one.file}${one.page}${one.box}` !== `${place.file}${place.page}${place.box}`,
      )
      .map((one) => ({ file: join(files, one.file), page: one.page, box: one.box }))
    for (const [w, way] of [...Object.keys(ways), 'lines'].entries()) {
      // Each place takes some of the programs and sizes, and all of them take part in the end.
      const program = programs[(n + w) % programs.length] ?? 'poppler'
      for (const dpi of [dpis[(n + w) % 6] ?? 150, dpis[(n + w + 3) % 6] ?? 150]) {
        const sheet = page(program, file, place.page ?? 1, dpi)
        const box =
          ways[way]?.(place.box, size.width, size.height) ?? (await betweenLines(sheet, place.box))
        if (!box) continue
        const picture = await cut(sheet, box, `true-${shard}`)
        if (picture) {
          counts.true++
          const spot = { file, page: place.page, box }
          const seen = await compare.measurePlace(picture, spot, place.box, rivals)
          const said = await compare.showsPlace(picture, spot, place.box, rivals)
          if (typeof seen !== 'string') {
            lowest.like = Math.min(lowest.like, seen.like)
            lowest.inside = Math.min(lowest.inside, seen.inside)
          }
          if (!said.ok) {
            counts.refused++
            console.log(
              `refused a true one: ${task} ${place.box.map((v) => v.toFixed(3))} ${way} ${program} ${dpi} dpi: ${said.reason}`,
            )
          }
          // The same picture, taken from another value of this page.
          const other = rivals.find(
            (one) =>
              one.file === file &&
              one.page === place.page &&
              Math.abs(one.box[1] - place.box[1]) > 0.008,
          )
          if (!other) continue
          const [x, y] = [other.box[0] - place.box[0], other.box[1] - place.box[1]]
          const moved: Box = [box[0] + x, box[1] + y, box[2] + x, box[3] + y]
          const wrong = await cut(sheet, moved, `near-${shard}`)
          if (!wrong) continue
          counts.near++
          if ((await compare.showsPlace(wrong, spot, place.box, rivals)).ok) {
            counts.passed++
            console.log(
              `took another place: ${task} ${place.box.map((v) => v.toFixed(3))} ${way} ${program} ${dpi} dpi`,
            )
          }
        }
      }
    }
  }
} finally {
  await closeBrowser()
  rmSync(work, { recursive: true, force: true })
}
console.log(
  `${counts.true} true pictures, ${counts.refused} refused, lowest likeness ${lowest.like.toFixed(2)} and ${lowest.inside.toFixed(2)} | ` +
    `${counts.near} of other places, ${counts.passed} taken`,
)
