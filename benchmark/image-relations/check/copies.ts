import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import sharp from 'sharp'
import { convert, findCopies } from '../../../src/index.ts'
import { type Inputs, isHeld, pictures, pinned, repository } from './inputs.ts'
import type { Answer } from './score.ts'
import type { Result, Task } from './task.ts'

interface Named {
  readonly name: string
  readonly input: Uint8Array
}
type Report = Awaited<ReturnType<typeof findCopies>>

const hashOf = (list: readonly Named[]) => {
  const hash = createHash('sha256')
  for (const { input } of list) hash.update(input)
  return hash.digest('hex')
}
const size = async (image: Uint8Array) => {
  const { width, height } = await sharp(image).metadata()
  return { width, height }
}
const jpeg = (image: ReturnType<typeof sharp>, quality: number) =>
  image.jpeg({ quality }).toBuffer()

/** One of twelve changes, by number. */
async function changedCopy(photo: Uint8Array, change: number, screen: string): Promise<Buffer> {
  const { width: w, height: h } = await size(photo)
  const image = () => sharp(photo)
  const part = (share: number) => ({
    left: Math.floor((1 - share) * 0.53 * w),
    top: Math.floor((1 - share) * 0.37 * h),
    width: Math.floor(share * w),
    height: Math.floor(share * h),
  })
  const resized = (share: number) =>
    image().resize(Math.floor(w * share), Math.floor(h * share), { fit: 'fill' })
  switch (change) {
    case 0:
      return jpeg(resized(0.5), 81)
    case 1:
      return jpeg(resized(0.25), 50)
    case 2:
      return jpeg(image().linear(1.15, 0), 81)
    case 3: {
      const cover = {
        width: Math.floor(w * 0.45),
        height: Math.floor(h * 0.4),
        channels: 3 as const,
      }
      const input = { create: { ...cover, background: '#fff' } }
      return jpeg(image().composite([{ input, left: 0, top: 0 }]), 81)
    }
    case 4:
      return jpeg(image().extract(part(0.8)), 81)
    case 5:
      return jpeg(image().extract(part(0.5)), 81)
    case 6:
      return jpeg(image().extract(part(0.25)), 81)
    case 7:
      return jpeg(image().rotate(90), 81)
    case 8:
      return jpeg(image().rotate(7, { background: '#000' }), 81)
    case 9:
      return jpeg(image().flop(), 81)
    case 10: {
      const box = part(0.7)
      const [a, b] = [Math.floor(box.width / 2), Math.floor(box.height / 2)]
      return jpeg(image().extract(box).resize(a, b, { fit: 'fill' }).greyscale(), 81)
    }
    default: {
      const page = await sharp(screen)
        .resize(2 * w, 2 * h, { fit: 'fill' })
        .flatten()
        .toBuffer()
      const at = { left: Math.floor(w / 3), top: Math.floor(h / 2) }
      return jpeg(sharp(page).composite([{ input: Buffer.from(photo), ...at }]), 81)
    }
  }
}

/** Photos of which some have a changed copy. Every copy must join its photo, and nothing else. */
async function collection(inputs: Inputs, photos: number, copies: number): Promise<Result> {
  const { small, photos: large, screens } = pictures(inputs)
  const first = small.slice(0, 249)
  const files: Named[] = []
  const sources: { name: string; bytes: string }[] = []
  const add = async (source: string, image: ReturnType<typeof sharp>) => {
    const i = sources.length
    const number = String(i).padStart(4, '0')
    const input = await jpeg(image, 93)
    files.push({ name: `a${number}.jpg`, input })
    sources.push({ name: source, bytes: createHash('sha256').update(input).digest('hex') })
    if (i >= copies) return
    const change = (7 * i + 3) % 12
    const screen = screens[Math.floor(i / 12) % screens.length] ?? ''
    files.push({
      name: `b${number}-${change}.jpg`,
      input: await changedCopy(input, change, screen),
    })
  }
  for (const file of [...first.filter((_, i) => i % 4), ...first.filter((_, i) => i % 4 === 0)])
    if (sources.length < photos) await add(basename(file), sharp(file))
  for (const file of large) {
    if (sources.length >= photos) break
    const { width, height } = await sharp(file).metadata()
    const [w, h] = [Math.floor(width / 4), Math.floor(height / 4)]
    for (let j = 0; j < 16 && sources.length < photos; j++) {
      const area = { left: (j % 4) * w, top: (j >> 2) * h, width: w, height: h }
      await add(`${basename(file)} part ${j}`, sharp(file).extract(area))
    }
  }
  const report = await findCopies(files)
  const row = `copies, ${copies} among ${photos.toLocaleString('en-US')} photos`
  const answers: Answer[] = []
  const source = (name: string) => sources[Number(name.slice(1, 5))]
  const held = (name: string) => isHeld((source(name)?.name ?? '').replace(/ part \d+$/, ''))
  for (const { name } of files.filter((file) => file.name.startsWith('b'))) {
    const original = `a${name.slice(1, 5)}.jpg`
    const together = report.groups.some(
      ({ names }) => names.includes(name) && names.includes(original),
    )
    answers.push({
      row,
      id: `${name} of ${source(name)?.name}`,
      held: held(name),
      asked: 1,
      right: together ? 1 : 0,
      wrong: 0,
      ...(together ? {} : { detail: links(report, name) }),
    })
  }
  for (const { names } of report.groups) {
    // Two empty parts of the sky are the same picture, byte for byte.
    if (new Set(names.map((name) => source(name)?.bytes)).size === 1) continue
    const [name = ''] = names
    const detail = `One group: ${names.join(', ')}`
    const id = `group ${name}`
    answers.push({ row, id, held: held(name), asked: 0, right: 0, wrong: 1, detail })
  }
  return { answers, digest: hashOf(files) }
}
const links = (report: Report, name: string) => {
  const found = report.links.filter(({ from, to }) => from === name || to === name)
  return found.length
    ? found.map(({ from, to, kind }) => `${from} ${kind} ${to}`).join('; ')
    : 'no link'
}

/** Ten versions of one photo. */
async function versions(file: string): Promise<Named[]> {
  const image = () => sharp(file)
  const { width: w, height: h } = await image().metadata()
  const crop = { width: Math.round(w * 0.7), height: Math.round(h * 0.7) }
  const list = {
    'saved at 80.jpg': image().jpeg({ quality: 80 }),
    'saved at 50.jpg': image().jpeg({ quality: 50 }),
    'half size.jpg': image()
      .resize(Math.round(w / 2))
      .jpeg(),
    'crop.png': image()
      .extract({ left: 40, top: 30, ...crop })
      .png(),
    'mirror.jpg': image().flop().jpeg(),
    'turned.jpg': image().rotate(90).jpeg(),
    'saved.webp': image().webp({ quality: 70 }),
    'gray.jpg': image().greyscale().jpeg(),
    'brighter.jpg': image().modulate({ brightness: 1.15 }).jpeg(),
    'double size.jpg': image()
      .resize(w * 2)
      .jpeg(),
  }
  return Promise.all(
    Object.entries(list).map(async ([name, made]) => ({ name, input: await made.toBuffer() })),
  )
}

/** Questions about one picture: where does it occur, and what if it is not there? */
async function questions(inputs: Inputs): Promise<Result> {
  const { small } = pictures(inputs)
  const asked = [7, 21, 38, 52].flatMap((i) => small[i] ?? [])
  const others = small.slice(160, 200)
  const absent = small.slice(230, 236)
  const work = join(repository, '.tmp/image-relations')
  mkdirSync(work, { recursive: true })
  const folder = mkdtempSync(join(work, 'questions-'))
  try {
    const set = join(folder, 'set')
    mkdirSync(set)
    const files: Named[] = []
    for (const [i, file] of others.entries())
      files.push({ name: `other ${i}.jpg`, input: await jpeg(sharp(file), 88) })
    for (const [i, file] of asked.entries())
      for (const { name, input } of await versions(file))
        files.push({ name: `photo ${i} ${name}`, input })
    for (const { name, input } of files) writeFileSync(join(set, name), input)
    const index = join(folder, 'index')
    const answers: Answer[] = []
    const ask = async (name: string, input: Uint8Array) => {
      files.push({ name, input })
      writeFileSync(join(folder, name), input)
      const { places, notes } = await findCopies(set, { of: join(folder, name), index })
      const names = places.map(({ picture }) => basename(String(picture.file)))
      return { names, notes: notes.join(' ') }
    }
    for (const [i, file] of asked.entries()) {
      const { width: w, height: h } = await sharp(file).metadata()
      const crop = { left: 0.3 * w, top: 0.3 * h, width: 0.4 * w, height: 0.4 * h }
      const [left = 0, top = 0, width = 0, height = 0] = Object.values(crop).map(Math.round)
      const part = sharp(file).extract({ left, top, width, height })
      for (const [row, name, image] of [
        ['copies, ten versions of a whole photo', `whole ${i}.png`, sharp(file).png()],
        ['copies, ten versions of a crop', `crop ${i}.jpg`, part.jpeg()],
      ] as const) {
        const { names, notes } = await ask(name, await image.toBuffer())
        const good = names.filter((found) => found.startsWith(`photo ${i} `))
        const missed = files.filter(
          (made) => made.name.startsWith(`photo ${i} `) && !good.includes(made.name),
        )
        const wrong = names.filter((found) => !good.includes(found))
        const text = [
          ...missed.map((made) => `missed ${made.name}`),
          ...wrong.map((found) => `wrong ${found}`),
        ]
        answers.push({
          row,
          id: `${name} of ${basename(file)}`,
          held: isHeld(basename(file)),
          asked: 10,
          right: 10 - missed.length,
          wrong: wrong.length,
          ...(text.length ? { detail: `${text.join('; ')}. Notes: ${notes || 'none'}` } : {}),
        })
      }
    }
    for (const [i, file] of absent.entries()) {
      const { names } = await ask(`absent ${i}.jpg`, await jpeg(sharp(file), 85))
      answers.push({
        row: 'copies, a picture that is not there',
        id: basename(file),
        held: isHeld(basename(file)),
        asked: 1,
        right: names.length ? 0 : 1,
        wrong: names.length,
        ...(names.length ? { detail: names.join(', ') } : {}),
      })
    }
    return { answers, digest: hashOf(files) }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

const matchFiles = pinned.files.map(({ file }) => file).filter((file) => file.startsWith('match/'))
const stem = (file: string) => basename(file).replace(/\.\w+$/, '')

/** Real photos of paintings, and versions of one motif that are other works. */
async function paintings(inputs: Inputs): Promise<Result> {
  const files = matchFiles.filter((file) => /\/(g\d+|look(0\d|1[01]))-/.test(file))
  // A motif has two works, so both halves of a look-alike pair are their own work.
  const work = (name: string) =>
    name.startsWith('look') ? name.replace(/\.\w+$/, '') : (name.split('-')[0] ?? '')
  const report = await findCopies(files.map((file) => join(inputs.files, file)))
  const answers: Answer[] = []
  const names = files.map((file) => basename(file))
  const group = (name: string) => name.split('-')[0] ?? ''
  const nameOf = (entry: string) => basename(entry)
  for (const [i, a] of names.entries())
    for (const b of names.slice(i + 1)) {
      if (work(a) !== work(b)) continue
      const linked =
        report.links.some(
          ({ from, to }) =>
            (nameOf(from) === a && nameOf(to) === b) || (nameOf(from) === b && nameOf(to) === a),
        ) ||
        report.groups.some((one) => {
          const members = one.names.map(nameOf)
          return members.includes(a) && members.includes(b)
        })
      answers.push({
        row: 'copies, two photos of one painting linked',
        id: `${stem(a)} and ${stem(b)}`,
        held: isHeld(group(a)),
        asked: 1,
        right: linked ? 1 : 0,
        wrong: 0,
        ...(linked ? {} : { detail: 'no link' }),
      })
    }
  for (const one of report.groups) {
    const works = new Set(one.names.map((name) => work(nameOf(name))))
    if (works.size > 1)
      answers.push({
        row: 'copies, two photos of one painting linked',
        id: `group ${[...works].join(' ')}`,
        held: isHeld(group([...works][0] ?? '')),
        asked: 0,
        right: 0,
        wrong: 1,
        detail: `One group: ${one.names.map(nameOf).join(', ')}`,
      })
  }
  return { answers, digest: '' }
}

/** Two photos taken one after the other. The second one is no copy of the first, also on a page. */
async function shots(inputs: Inputs, number: string): Promise<Result> {
  const { web } = pictures(inputs)
  const [a = '', b = ''] = matchFiles
    .filter((file) => file.includes(`look${number}-`))
    .map((file) => join(inputs.files, file))
  const held = isHeld(`look${number}`)
  const answers: Answer[] = []
  const say = (row: string, way: string, together: boolean, want: boolean, report: Report) => {
    answers.push({
      row,
      id: `look${number} ${way}`,
      held,
      asked: 1,
      right: together === want ? 1 : 0,
      wrong: together && !want ? 1 : 0,
      ...(together === want
        ? {}
        : {
            detail: report.links.map((l) => `${l.from} ${l.kind} ${l.to}`).join('; ') || 'no link',
          }),
    })
  }
  const [apart, kept] = [
    'copies, another shot is no copy',
    'copies, the same shot changed in the same ways',
  ] as const
  const raw = await findCopies([a, b])
  say(apart, 'as raw files', raw.groups.length > 0, false, raw)
  const [first, second] = await Promise.all(
    [a, b].map(async (file) => {
      const { bytes } = await convert(file, { format: 'png' })
      const image = sharp(bytes).resize(2000, 2000, { fit: 'inside', withoutEnlargement: true })
      return image.flatten().png({ compressionLevel: 1 }).toBuffer()
    }),
  )
  if (!first || !second) throw new Error('A pair needs two photos')
  const { width: w, height: h } = await size(first)
  const page = await sharp(web[0]).resize(2400, 1800, { position: 'top' }).flatten().toBuffer()
  const placed = async (shot: Buffer, share: number, turn: number) => {
    const width = Math.round(w * share)
    const small = await sharp(shot).resize(width).rotate(turn).toBuffer()
    return jpeg(sharp(page).composite([{ input: small, left: 430, top: 210 }]), 85)
  }
  const crop = {
    left: Math.round(w * 0.2),
    top: Math.round(h * 0.1),
    width: Math.round(w * 0.7),
    height: Math.round(h * 0.7),
  }
  const ways: Readonly<Record<string, (shot: Buffer) => Promise<Buffer>>> = {
    'saved again': (shot) => jpeg(sharp(shot), 80),
    'at half size': (shot) => jpeg(sharp(shot).resize(Math.round(w / 2)), 80),
    cropped: (shot) => jpeg(sharp(shot).extract(crop), 85),
    'on a page at 60%': (shot) => placed(shot, 0.6, 0),
    'on a page at 30%': (shot) => placed(shot, 0.3, 0),
    'on a page at 50%, turned': (shot) => placed(shot, 0.5, 90),
  }
  const made: Named[] = []
  const original = { name: 'first.jpg', input: await jpeg(sharp(first), 95) }
  for (const [way, make] of Object.entries(ways))
    for (const [row, name, shot] of [
      [apart, 'other shot.jpg', second],
      [kept, 'same shot.jpg', first],
    ] as const) {
      const file = { name, input: await make(shot) }
      made.push(file)
      const report = await findCopies([original, file])
      say(row, way, report.groups.length > 0, row === kept, report)
    }
  return { answers, digest: hashOf(made) }
}

/** One collection is one task, so a quick run has a small collection in place of a tenth. */
export function copiesTasks(inputs: Inputs, quick: boolean): Task[] {
  if (quick) return [{ id: 'copies/20 among 60', cost: 20, run: () => collection(inputs, 60, 20) }]
  return [
    { id: 'copies/200 among 1000', cost: 280, run: () => collection(inputs, 1000, 200) },
    { id: 'copies/questions', cost: 90, run: () => questions(inputs) },
    { id: 'copies/paintings', cost: 53, run: () => paintings(inputs) },
    ...['12', '13', '14'].map((number) => ({
      id: `copies/shots ${number}`,
      cost: 55,
      run: () => shots(inputs, number),
    })),
  ]
}
