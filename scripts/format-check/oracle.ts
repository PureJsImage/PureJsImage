import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { jpeg2000Codec } from '../../src/codec-entries/jpeg2000.ts'
import { openPsd } from '../../src/codecs/psd.ts'
import { resource } from '../../src/codecs/psd-file.ts'
import { invalidInput } from '../../src/errors.ts'
import { defaultImageLimits } from '../../src/limits.ts'
import { openPdf } from '../../src/readers/pdf.ts'
import { dngDisplay } from '../../src/scientific/formats/dng/display.ts'
import { MemorySource } from '../../src/source.ts'
import { type Plane, picture, rows } from './pixels.ts'
import { alphaMatches, psdReference } from './psd.ts'
import { sampled, yuv } from './references.ts'

let srgb: Buffer | undefined
const python =
  process.env.PY ?? '/media/ard/samsung-2tb/projects/PureJsImage-corpus/.cache/oracles/bin/python'
function run(tool: string, args: string[], input?: Buffer) {
  try {
    return execFileSync(tool, args, {
      maxBuffer: 192 << 20,
      timeout: 60000,
      killSignal: 'SIGKILL',
      ...(input ? { input } : {}),
      stdio: 'pipe',
      env: {
        ...process.env,
        OPENBLAS_NUM_THREADS: '1',
        OMP_NUM_THREADS: '1',
        MAGICK_THREAD_LIMIT: '1',
        MAGICK_DISK_LIMIT: '256MiB',
        MAGICK_MEMORY_LIMIT: '192MiB',
      },
    })
  } catch (error) {
    if (error instanceof Error && 'stderr' in error && Buffer.isBuffer(error.stderr)) {
      const reason = error.stderr.toString().trim().split('\n').at(-1)
      if (reason) throw Error(`${tool} failed. ${reason}`)
    }
    throw error
  }
}
export function distance(a: Uint8Array, b: Uint8Array, wide = false) {
  if (!a.length || a.length !== b.length) throw Error(`Different sizes ${a.length} and ${b.length}`)
  if (wide) {
    if (a.length % 2) throw Error('Incomplete 16-bit sample')
    const left = new DataView(a.buffer, a.byteOffset, a.length)
    const right = new DataView(b.buffer, b.byteOffset, b.length)
    let sum = 0,
      max = 0
    for (let i = 0; i < a.length; i += 2) {
      const d = Math.abs(left.getUint16(i) - right.getUint16(i))
      max = Math.max(max, d)
      sum += d
    }
    return { max, mean: sum / (a.length / 2) }
  }
  let max = 0,
    sum = 0
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0))
    max = Math.max(max, d)
    sum += d
  }
  return { max, mean: sum / a.length }
}
// A PDF mask hides the color under fully transparent pixels. The reader clears it to white.
// Check the mask separately so a missing mark cannot disappear from the comparison.
export function visibleRgb(data: Uint8Array, reference: Uint8Array, alpha: Uint8Array) {
  if (data.length !== 4 * alpha.length || reference.length !== 3 * alpha.length)
    throw Error('Different mask dimensions')
  const rgb = new Uint8Array(reference.length)
  const opacity = new Uint8Array(alpha.length)
  for (let i = 0; i < alpha.length; i++) {
    opacity[i] = data[4 * i + 3] ?? 0
    for (let j = 0; j < 3; j++) {
      rgb[3 * i + j] = data[4 * i + j] ?? 0
      if (alpha[i] === 0) reference[3 * i + j] = 255
    }
  }
  return { rgb, opacity }
}

export interface Comparison {
  name: string
  max: number
  mean: number
  pass: boolean
}

export class Oracle {
  readonly sha256: string
  path: string
  bytes: Buffer
  results: Comparison[] = []
  compare?: (p: Plane, data: Uint8Array) => Promise<void>
  constructor(path: string, bytes: Buffer) {
    this.sha256 = createHash('sha256').update(bytes).digest('hex')
    this.path = path
    this.bytes = bytes
  }
  python(code: string, ...args: string[]) {
    return run(python, ['-I', '-c', `import sys; path=sys.argv[1]\n${code}`, this.path, ...args])
  }
  record(name: string, data: Uint8Array, reference: Uint8Array, max = 0, mean = max) {
    const d = distance(data, reference)
    this.results.push({ name, ...d, pass: d.max <= max && d.mean <= mean })
  }
  async dng() {
    this.compare = async (p, data) => {
      const channel = ['R', 'G', 'B'].indexOf(p.name)
      const raw = this.python(
        `import tifffile as t
f=t.TiffFile(path)
pages=[p for root in f.pages for p in [root, *list(root.pages or [])] if p.photometric in (32803,34892) and not p.is_reduced]
p,=pages
a=p.asarray(maxworkers=1)
if a.ndim==3: a=a[:,:,int(sys.argv[2])]
assert a.shape==(int(sys.argv[3]),int(sys.argv[4]))
sys.stdout.buffer.write(a.astype(">f4" if a.dtype.kind=="f" else ">u2").tobytes())`,
        String(channel),
        String(p.height),
        String(p.width),
      )
      this.record(`sensor ${p.name}`, data, raw)
      if (channel <= 0) {
        for await (const view of picture(dngDisplay('raw'), this.bytes)) {
          const developed = await rows(view)
          const small = await sharp(developed, {
            raw: { width: view.width, height: view.height, channels: 3 },
          })
            .resize(128, 128, { fit: 'fill' })
            .raw()
            .toBuffer()
          const ref = run('magick', [
            '-define',
            'dng:no-auto-bright=true',
            '-define',
            'dng:user-flip=0',
            this.path,
            '-resize',
            '128x128!',
            '-depth',
            '8',
            'rgb:-',
          ])
          this.record('LibRaw', small, ref, 255, 24)
        }
      }
    }
  }
  htWriter() {
    const start = this.bytes.indexOf(Buffer.from([255, 79, 255, 81]))
    if (start < 0 || !((this.bytes[start + 6] ?? 0) & 64))
      throw invalidInput('Expected an HTJ2K stream')
    const com = this.bytes.indexOf(Buffer.from([255, 100]), start)
    if (
      com < 0 ||
      com > this.bytes.indexOf(Buffer.from([255, 144]), start) ||
      com + 6 > this.bytes.length
    )
      return ''
    const length = this.bytes.readUInt16BE(com + 2)
    return (
      this.bytes
        .toString('latin1', com + 6, com + 2 + length)
        .match(/(?:OpenJPH|OpenHTJ2K|Grok|Kakadu)/iu)?.[0] ?? ''
    )
  }
  async ht() {
    this.compare = async (p, data) => {
      const out = this.python(
        `import imagecodecs as ic
d=open(path,'rb').read()
a=ic.jpeg2k_decode(d)
assert a.shape[:2]==(int(sys.argv[2]),int(sys.argv[3]))
sys.stdout.buffer.write(bytes([ic.jpeg2k_info(d)['reversible']])+a.astype(a.dtype.newbyteorder('>')).tobytes())`,
        String(p.height),
        String(p.width),
      )
      const name = out[0] ? 'OpenJPEG reversible' : 'OpenJPEG irreversible'
      if (this.sha256 === yuv.file) {
        if (createHash('sha256').update(data).digest('hex') !== yuv.pixels)
          throw Error('OpenJPEG YCbCr samples differ')
        for await (const view of picture(jpeg2000Codec, this.bytes))
          this.record(name, await rows(view), out.subarray(1))
        return
      }
      const d = distance(data, out.subarray(1), p.type === 'uint16')
      this.results.push({ name, ...d, pass: d.max <= (out[0] ? 0 : 1) })
    }
  }
  exrWriter() {
    const header = this.bytes.subarray(0, 4 << 20)
    for (let i = 8; i < header.length && header[i]; ) {
      const end = header.indexOf(0, i)
      if (end < 0) break
      const type = header.indexOf(0, end + 1)
      if (type < 0 || type + 5 > header.length) break
      const next = type + 5 + header.readUInt32LE(type + 1)
      if (next > header.length) break
      if (
        /^(software|writer|writingApplication)$/iu.test(header.toString('latin1', i, end)) &&
        header.toString('latin1', end + 1, type) === 'string'
      )
        return header.toString('utf8', type + 5, next)
      i = next
    }
    return ''
  }
  async exr() {
    this.compare = async (p, data) => {
      const reference = sampled.get(this.sha256)
      if (reference) {
        if (reference[p.name] !== createHash('sha256').update(data).digest('hex'))
          throw Error('OpenEXRCore samples differ')
        this.results.push({ name: `OpenEXRCore ${p.name}`, max: 0, mean: 0, pass: true })
        return
      }
      const ref = this.python(
        `import imagecodecs as ic
d=open(path,'rb').read()
info=ic.exr_info(d)
names=list(info["channels"])
a=ic.exr_decode(d)
assert a.shape[:2]==(int(sys.argv[3]),int(sys.argv[4]))
if a.ndim==3:
 if names==list("BGR"): names=list("RGB")
 if names==list("ABGR"): names=list("RGBA")
 a=a[:,:,names.index(sys.argv[2])]
sys.stdout.buffer.write(a.astype(">f4" if a.dtype.kind=="f" else ">u4").tobytes())`,
        p.name,
        String(p.height),
        String(p.width),
      )
      this.record(`OpenEXR ${p.type} ${p.name}`, data, ref)
    }
  }
  async psd() {
    const opened = await openPsd(new MemorySource(this.bytes), defaultImageLimits)
    // ImageMagick's -colorspace alone does not apply the document's ICC profile.
    const tagged = opened.file.resources.has(resource.icc)
    if (tagged)
      srgb ??= this.python(
        'from PIL import ImageCms as c; sys.stdout.buffer.write(c.ImageCmsProfile(c.createProfile("sRGB")).tobytes())',
      )
    this.compare = async (p, data) => {
      const { reader, ref, max, mean } = psdReference(
        this.path,
        this.sha256,
        opened,
        p,
        tagged ? srgb : undefined,
        (args, input) => run('magick', args, input),
      )
      const d = distance(data, ref, p.type.endsWith('16'))
      const pass = d.max <= max && d.mean <= mean && alphaMatches(p, data, ref)
      this.results.push({ name: `${reader} ${p.name}`, ...d, pass })
    }
  }
  pdfInfo() {
    return run('pdfinfo', [this.path]).toString()
  }
  async pdf() {
    const pdf = await openPdf(this.bytes)
    const lines = run('pdfimages', ['-list', this.path])
      .toString()
      .trim()
      .split('\n')
      .slice(2)
      .map((s) => s.trim().split(/\s+/u))
    const images = lines.filter((r) => r[2] === 'image' || r[2] === 'stencil')
    const pages = Number(this.pdfInfo().match(/^Pages:\s+(\d+)/mu)?.[1])
    this.results.push({
      name: 'Poppler inventory',
      max: Math.abs(pages - pdf.report.pageCount),
      mean: 0,
      pass:
        pages === pdf.report.pageCount &&
        images.length === pdf.pictures.length &&
        images.every(
          (r, i) =>
            Number(r[0]) === pdf.pictures[i]?.page &&
            Number(r[3]) === pdf.pictures[i]?.width &&
            Number(r[4]) === pdf.pictures[i]?.height,
        ),
    })
    this.compare = async (p, data) => {
      if (p.name === 'scan') {
        const page = pdf.report.pages.find((x) => x.scan)
        if (!page) throw Error('Missing scan')
        const ppm = run('pdftoppm', [
          '-f',
          String(page.page),
          '-l',
          String(page.page),
          '-cropbox',
          '-singlefile',
          page.rotation % 180 ? '-ry' : '-rx',
          String(((p.width - 0.0001) * 72) / page.width),
          page.rotation % 180 ? '-rx' : '-ry',
          String(((p.height - 0.0001) * 72) / page.height),
          this.path,
        ])
        const header = `P6\n${p.width} ${p.height}\n255\n`
        if (!ppm.toString('ascii', 0, header.length).startsWith(header))
          throw Error('Scan dimensions differ')
        this.record('pdftoppm', data, ppm.subarray(header.length), 255, 5)
        return
      }
      const first = images[0]
      if (!first) throw Error('No Poppler figure')
      const dir = mkdtempSync(join(tmpdir(), 'figure-'))
      try {
        const base = join(dir, 'p')
        run('pdfimages', ['-f', String(first[0]), '-l', String(first[0]), '-png', this.path, base])
        const ref = await sharp(`${base}-000.png`)
          .removeAlpha()
          .toColourspace('srgb')
          .raw()
          .toBuffer()
        const mask = lines[lines.indexOf(first) + 1]?.[2]
        if (mask === 'mask' || mask === 'smask') {
          if (p.depth !== 4) throw Error('Missing alpha')
          const alpha = await sharp(`${base}-001.png`)
            .resize(p.width, p.height, {
              fit: 'fill',
              kernel: mask === 'mask' ? 'nearest' : 'lanczos3',
            })
            .greyscale()
            .raw()
            .toBuffer()
          const { rgb, opacity } = visibleRgb(data, ref, alpha)
          this.record('alpha', opacity, alpha)
          data = rgb
        }
        const encoding = first[8]
        const lossy = encoding === 'jpeg' || encoding === 'jpx'
        this.record(
          lossy ? `pdfimages ${encoding}` : 'pdfimages lossless',
          data,
          ref,
          lossy ? 3 : 0,
        )
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  }
}
