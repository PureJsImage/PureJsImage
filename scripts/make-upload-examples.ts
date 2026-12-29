// Run node scripts/make-upload-examples.ts [Ultra_HDR_Samples_Originals_05.jpg]
// Node 26, sharp 0.35.5, FFmpeg 8 with libx265 and libx264, ImageMagick 7,
// DejaVu Sans and DejaVu Sans Bold. See docs-astro/src/data/upload/examples.ts
// for the sources. The optional input is original 05 from Ultra HDR Samples.
// Without it, keep the checked-in HDR derivative. Run tests/upload-examples.test.ts
// after replacing files. Compare pictures before updating the catalog hashes.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { crc32 } from '../src/codecs/crc32.ts'
import { convert } from '../src/convert/node.ts'
import { openGainMapImage } from '../src/hdr/index.ts'
import { directory } from '../src/photo-tags.ts'
import { box } from '../tests/fixtures/heif-sequence.ts'
import { adobeRgbProfile, displayP3RgbProfile } from '../tests/icc-fixtures.ts'
import { makeDng } from '../tests/support/dng.ts'
import { makePsd, u16, u32 } from '../tests/support/make-psd.ts'

const site = 'docs-astro/public'
const app = `${site}/demo-data/app`
const output = `${site}/demo-data/upload/`
const galaxy = `${site}/assets/readme/hubble-galaxy.jpg`
const nebula = `${site}/assets/readme/hubble-nebula.jpg`
const geyser = `${site}/demo-data/old-faithful-preview.jpg`
const harbor = `${app}/before.png`
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
function save(name: string, data: Uint8Array) {
  writeFileSync(output + name, data)
  console.log(name, data.length, hash(data))
}

// Ask FFmpeg for an MP4 sample and its decoder configuration. The HEIF item
// locations below are absolute offsets into the mdat box that we write.
function intra(width: number, height: number) {
  const movie = execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-i',
    galaxy,
    '-vf',
    `scale=${width}:${height},transpose=cclock,setsar=1,format=yuv420p`,
    '-frames:v',
    '1',
    '-c:v',
    'libx265',
    '-x265-params',
    'pools=none:frame-threads=1:info=0:log-level=error:keyint=1',
    '-tag:v',
    'hvc1',
    '-movflags',
    'empty_moov+frag_keyframe',
    '-f',
    'mp4',
    'pipe:1',
  ])
  function payload(type: string) {
    const i = movie.indexOf(type)
    if (i < 4) throw Error(`Missing ${type}`)
    const end = i - 4 + movie.readUInt32BE(i - 4)
    if (end > movie.length || end <= i + 4) throw Error(`Invalid ${type}`)
    return movie.subarray(i + 4, end)
  }
  const config = payload('hvcC')
  return { data: payload('mdat'), properties: [box('ispe', 0, height, width), box('hvcC', config)] }
}

function heic() {
  const main = intra(600, 400)
  const thumb = intra(120, 80)
  const exif = Buffer.concat([u32(0), directory({ software: 'PureJsImage' })])
  const ftyp = box('ftyp', 'heic', 0, 'mif1heic')
  const images = [main.data, thumb.data, exif]
  // Item 1 is the cover. Items 2 and 3 point back to it as thumbnail and EXIF.
  // iloc uses four bytes each for the absolute offset and the extent length.
  // Each image gets its own dimensions and HEVC config, plus rotation property 5.
  const meta = (offset: number) =>
    box(
      'meta',
      0,
      box('hdlr', 0, 0, 'pict', 0, 0, 0, 'Example\0'),
      box('pitm', 0, Buffer.from(u16(1))),
      box(
        'iinf',
        0,
        Buffer.from(u16(3)),
        ...['hvc1', 'hvc1', 'Exif'].map((type, i) =>
          box('infe', 2 << 24, (i + 1) << 16, type, '\0'),
        ),
      ),
      box(
        'iloc',
        0,
        0x44000003,
        ...images.map((data, i) => {
          const entry = Buffer.concat([u16(i + 1), u16(0), u16(1), u32(offset), u32(data.length)])
          offset += data.length
          return entry
        }),
      ),
      box(
        'iref',
        0,
        box('thmb', Buffer.from([0, 2, 0, 1, 0, 1])),
        box('cdsc', Buffer.from([0, 3, 0, 1, 0, 1])),
      ),
      box(
        'iprp',
        box('ipco', ...main.properties, ...thumb.properties, box('irot', Buffer.from([3]))),
        box('ipma', 0, 2, Buffer.from([0, 1, 3, 1, 0x82, 0x85, 0, 2, 3, 3, 0x84, 0x85])),
      ),
    )
  return Buffer.concat([ftyp, meta(ftyp.length + meta(0).length + 8), box('mdat', ...images)])
}
save('galaxy.heic', heic())
const original = process.argv[2]
if (original) {
  const source = readFileSync(original)
  if (hash(source) !== '9db9e5476c9075dfcdb2ba88843c3f81ceba1b515db2ad7cef415828026ba852')
    throw Error('Expected Pixel original 05')
  const hdr = await openGainMapImage(source)
  save('pixel.jpg', await hdr.resize({ width: 510, height: 384 }).jpeg({ metadataMode: 'dual' }))
}

function marker(jpeg: Buffer, id: number, body: Buffer) {
  return Buffer.concat([
    jpeg.subarray(0, 2),
    Buffer.from([255, id]),
    u16(body.length + 2),
    body,
    jpeg.subarray(2),
  ])
}
const sideways = await sharp(`${site}/demo-data/old-faithful.jpg`)
  .extract({ left: 610, top: 95, width: 1020, height: 680 })
  .resize(600)
  .rotate(270)
  .jpeg({ quality: 82 })
  .toBuffer()
save(
  'sideways.jpg',
  marker(sideways, 225, Buffer.concat([Buffer.from('Exif\0\0'), directory({ orientation: 6 })])),
)
save(
  'position.jpg',
  await sharp(geyser)
    .extract({ left: 30, top: 0, width: 660, height: 300 })
    .withExif({
      IFD0: { Model: 'Demo camera', DateTime: '2024:01:01 12:00:00' },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '0/1 0/1 0/1',
        GPSLongitudeRef: 'E',
        GPSLongitude: '0/1 0/1 0/1',
      },
    })
    .jpeg()
    .toBuffer(),
)

const map = `${app}/changes/map-2025.png`
for (const [name, photo, profile] of [
  ['adobe', map, adobeRgbProfile()],
  ['p3', nebula, displayP3RgbProfile()],
] as const) {
  const jpeg = await sharp(photo)
    .resize(640)
    .jpeg({ quality: 90, chromaSubsampling: '4:4:4' })
    .toBuffer()
  save(
    `${name}.jpg`,
    marker(jpeg, 226, Buffer.concat([Buffer.from('ICC_PROFILE\0\x01\x01'), profile])),
  )
}
save(
  'print.jpg',
  execFileSync('magick', [galaxy, '-colorspace', 'CMYK', '-strip', '-quality', '80', 'jpg:-']),
)
save(
  'billing.bmp',
  execFileSync('magick', [
    `${app}/changes/settings-before.png`,
    '-resize',
    '640',
    '+dither',
    '-colors',
    '128',
    '-compress',
    'RLE',
    'BMP3:-',
  ]),
)
save('island.webp', await sharp(map).resize(640).webp({ quality: 85 }).toBuffer())
// Leave the full header but only the first part of the scan.
save('cut.jpg', readFileSync(nebula).subarray(0, 33580))

// An eight-bit RGGB sample for every pixel. The preview keeps all three channels.
const land = await sharp(`${app}/satellite.tif`)
  .extract({ left: 0, top: 1200, width: 1536, height: 1024 })
  .resize(432)
  .jpeg({ quality: 70 })
  .toBuffer()
const {
  data: rgb,
  info: { width, height },
} = await sharp(land).raw().toBuffer({ resolveWithObject: true })
const cfa = Buffer.alloc(width * height)
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const i = y * width + x
    cfa[i] = rgb.readUInt8(i * 3 + (x % 2) + (y % 2))
  }
}
save(
  'bay.dng',
  makeDng({
    width,
    height,
    bits: 8,
    pixels: cfa,
    preview: land,
    extra: [
      [50708, 2, [...Buffer.from('PureJsImage simulated RGGB\0')]],
      [50778, 3, [21]],
    ],
  }),
)

// Render the two fax sheets at the same pixel size. Strip timestamps and comments.
const fax = ['Departure board', 'Return crossings'].flatMap((title, page) => {
  const rows = page
    ? [
        '13:00    South Pier to Harbor',
        '14:30    Gull Island to Harbor',
        '17:15    West Dock to Harbor',
      ]
    : [
        '08:00    Harbor to South Pier',
        '09:30    Harbor to Gull Island',
        '11:15    Harbor to West Dock',
      ]
  return [
    '(',
    '-size',
    '680x880',
    'xc:white',
    '-fill',
    'black',
    '-draw',
    'rectangle 48,48 632,140 rectangle 48,710 632,715',
    '-font',
    'DejaVu-Sans-Bold',
    '-pointsize',
    '32',
    '-fill',
    'white',
    '-annotate',
    '+72+106',
    'HARBOR   /   FERRY SERVICE',
    '-fill',
    'black',
    '-pointsize',
    '42',
    '-annotate',
    '+48+236',
    title,
    '-font',
    'DejaVu-Sans',
    '-pointsize',
    '29',
    ...rows.flatMap((row, i) => ['-annotate', `+48+${350 + 80 * i}`, row]),
    '-pointsize',
    '24',
    '-annotate',
    '+48+635',
    'Please arrive 15 minutes before sailing.',
    '-annotate',
    '+48+785',
    `WEEKDAYS                         PAGE ${page + 1} OF 2`,
    ')',
  ]
})
save(
  'ferry.tiff',
  execFileSync('magick', [
    ...fax,
    '-threshold',
    '50%',
    '-type',
    'bilevel',
    '-strip',
    '-compress',
    'Group4',
    'tiff:-',
  ]),
)

// Use the original art at its native resolution. Put the title in its own band.
const city = await sharp(harbor).removeAlpha().raw().toBuffer()
const band = execFileSync('magick', [
  '-size',
  '640x116',
  'xc:#161933',
  '-fill',
  '#ffda84',
  '-font',
  'DejaVu-Sans-Bold',
  '-pointsize',
  '47',
  '-annotate',
  '+30+72',
  'NIGHT FERRY',
  '-pointsize',
  '20',
  '-fill',
  'white',
  '-annotate',
  '+451+66',
  'GULL ISLAND',
  '-depth',
  '8',
  'rgb:-',
])
const channels = (data: Buffer) =>
  [0, 1, 2].map((k) =>
    Uint8Array.from({ length: data.length / 3 }, (_, i) => data.readUInt8(i * 3 + k)),
  )
save(
  'poster.psd',
  makePsd({
    width: 640,
    height: 516,
    planes: channels(Buffer.concat([city, band])),
    compression: 2,
    layers: [
      { name: 'Skyline', height: 400, top: 0, data: city },
      { name: 'Title', height: 116, top: 400, data: band },
    ].map(({ data, ...layer }) => ({
      ...layer,
      width: 640,
      channels: channels(data).map((plane, k) => [k, plane] as const),
    })),
  }),
)

// Inverse depth. Distant sky, rear skyline, front buildings, then water
// getting closer. The colors and waterline come from scripts/harbor-samples.ts.
const depth = Buffer.alloc(640 * 400)
const foreground = new Set([0x192044, 0x343469, 0x484581, 0xffd588])
for (let i = 0; i < depth.length; i++) {
  const color = city.readUIntBE(i * 3, 3)
  const y = Math.floor(i / 640)
  // The light and lettering on the tower share a color with the sun and stars.
  const x = i % 640
  const tower = (x >= 316 && x < 324 && y >= 54 && y < 120) || (x >= 288 && x < 352 && y >= 120)
  depth[i] =
    y >= 272 ? 128 + y - 272 : tower || foreground.has(color) ? 128 : color === 0x754e8c ? 65 : 0
}
const mask = await sharp(depth, { raw: { width: 640, height: 400, channels: 1 } })
  .toColourspace('b-w')
  .png()
  .toBuffer()
function packet(fields: string) {
  return (
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" ' +
    fields +
    '/></rdf:RDF></x:xmpmeta>'
  )
}
const depthXmp = packet(
  'xmlns:GDepth="http://ns.google.com/photos/1.0/depthmap/" GDepth:Format="RangeInverse" GDepth:Near="1" GDepth:Far="500" GDepth:Mime="image/png" GDepth:Data="' +
    mask.toString('base64') +
    '"',
)
save('depth.jpg', await sharp(harbor).withXmp(depthXmp).jpeg({ quality: 90 }).toBuffer())

// The poster precedes the first frame control. Each frame starts from the
// same skyline and moves the ferry from scripts/harbor-samples.ts.
function chunk(type: string, ...parts: Uint8Array[]) {
  const body = Buffer.concat([Buffer.from(type), ...parts])
  return Buffer.concat([u32(body.length - 4), body, u32(crc32(body))])
}
const size = [u32(640), u32(400)]
function png(bits: number, ...chunks: Buffer[]) {
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ...size, Buffer.from([bits, 2, 0, 0, 0])),
    ...chunks,
    chunk('IEND'),
  ])
}
function scanlines(pixels: Buffer, stride: number) {
  const lines = Buffer.alloc((stride + 1) * 400)
  for (let y = 0; y < 400; y++)
    pixels.copy(lines, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  return deflateSync(lines, { level: 9 })
}
const frames = 12
const animation = [chunk('acTL', u32(frames), u32(0)), chunk('IDAT', scanlines(city, 1920))]
for (let frame = 0; frame < frames; frame++) {
  const data = Buffer.from(city)
  for (let y = 308; y < 341; y++) {
    const cabin = y < 325
    const start = (640 * y + 14 + 48 * frame + (cabin ? 25 : 0)) * 3
    data.fill(Buffer.from(cabin ? 'fff6d0' : 'ff6482', 'hex'), start, start + (cabin ? 34 : 84) * 3)
  }
  animation.push(
    chunk('fcTL', u32(frame * 2), ...size, u32(0), u32(0), u16(1), u16(8), Buffer.alloc(2)),
    chunk('fdAT', u32(frame * 2 + 1), scanlines(data, 1920)),
  )
}
save('crossing.png', png(8, ...animation))

// Paint a sunrise directly in 16 bits. Adjacent rows in the upper sky
// differ by less than a single eight-bit step.
const dawn = Buffer.alloc(640 * 400 * 6)
for (let y = 0; y < 400; y++) {
  const sky = [10240 + 178 * y, 9472 + 105 * y, 26624 + 45 * y]
  for (let x = 0; x < 640; x++) {
    const back = 240 + 25 * Math.cos(x / 43) + 13 * Math.sin(x / 18)
    const front = 310 + 51 * Math.sin(x / 146) + 12 * Math.cos(x / 25)
    const color =
      y > front
        ? [5800, 6500, 15360]
        : y > back
          ? [21000, 14000, 31600]
          : (x - 415) ** 2 + (y - 190) ** 2 < 65 ** 2
            ? [65535, 55500, 37500]
            : sky
    for (const [i, value] of color.entries()) dawn.writeUInt16BE(value, 6 * (y * 640 + x) + i * 2)
  }
}
save('sunrise.png', png(16, chunk('IDAT', scanlines(dawn, 3840))))

// Keep the ferry in the middle of the cover. The offset counts back from EOF.
const ferry = (frame: number) => {
  const data = Buffer.from(city)
  for (let y = 308; y < 341; y++) {
    const cabin = y < 325
    const start = (640 * y + 8 + 18 * frame + (cabin ? 25 : 0)) * 3
    data.fill(Buffer.from(cabin ? 'fff6d0' : 'ff6482', 'hex'), start, start + (cabin ? 34 : 84) * 3)
  }
  return data
}
const clip = execFileSync(
  'ffmpeg',
  [
    '-loglevel',
    'error',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-s',
    '640x400',
    '-r',
    '10',
    '-i',
    'pipe:0',
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-threads',
    '1',
    '-crf',
    '24',
    '-movflags',
    'empty_moov+frag_keyframe',
    '-f',
    'mp4',
    'pipe:1',
  ],
  { input: Buffer.concat(Array.from({ length: 30 }, (_, i) => ferry(i))) },
)
const video = packet(
  `xmlns:GCamera="http://ns.google.com/photos/1.0/camera/" GCamera:MotionPhoto="1" GCamera:MotionPhotoVersion="1" GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${clip.length}"`,
)
const still = await sharp(ferry(15), { raw: { width: 640, height: 400, channels: 3 } })
  .withXmp(video)
  .jpeg()
  .toBuffer()
save('motion.jpg', Buffer.concat([still, clip]))
console.log('film', clip.length)

// Cast the shadow from the rounded outline of the project mark.
const mark = await sharp(`${site}/assets/brand/purejsimage-brand-mark-512.png`)
  .resize(388)
  .png()
  .toBuffer()
const shadow = await sharp({
  create: { width: 512, height: 512, channels: 4, background: '#00000000' },
})
  .composite([{ input: mark, left: 62, top: 80 }])
  .png()
  .toBuffer()
const alpha = await sharp(shadow).blur(16).extractChannel('alpha').raw().toBuffer()
const ink = Buffer.alloc(512 * 512 * 4)
for (const [i, a] of alpha.entries()) ink.writeUInt32BE(0x23175000 + Math.round(a * 0.56), i * 4)
save(
  'logo.png',
  await sharp(ink, { raw: { width: 512, height: 512, channels: 4 } })
    .composite([{ input: mark, left: 62, top: 44 }])
    .png({ compressionLevel: 9 })
    .toBuffer(),
)

// The grid never needs an original file or the experimental HEIC reader.
for (const [id, name] of Object.entries({
  hdr: 'pixel.jpg',
  sideways: 'sideways.jpg',
  position: 'position.jpg',
  large: '../old-faithful-preview.jpg',
  depth: 'depth.jpg',
  motion: 'motion.jpg',
  adobe: 'adobe.jpg',
  p3: 'p3.jpg',
  print: 'print.jpg',
  logo: 'logo.png',
  screen: '../app/screenshot.png',
  apng: 'crossing.png',
  fax: 'ferry.tiff',
  sunrise: 'sunrise.png',
  bmp: 'billing.bmp',
  psd: 'poster.psd',
  raw: 'bay.dng',
  renamed: 'island.webp',
  cut: 'cut.jpg',
  heic: '../../assets/readme/hubble-galaxy.jpg',
})) {
  const source = readFileSync(output + name)
  const pixels = ['apng', 'fax', 'psd', 'raw', 'bmp', 'cut'].includes(id)
    ? (
        await convert(source, {
          format: 'png',
          width: 300,
          ...(id === 'apng' ? { frame: 4 } : {}),
          ...(id === 'cut' ? { tolerantDecoding: 'partial' } : {}),
        })
      ).bytes
    : source
  const resize = (image: ReturnType<typeof sharp>) =>
    image.resize(288, 180, {
      fit: id === 'logo' || id === 'fax' ? 'contain' : 'cover',
      background: '#edf0fa',
    })
  const right = resize(sharp(id === 'cut' ? nebula : pixels).autoOrient())
  let left = resize(sharp(pixels))
  switch (id) {
    case 'adobe':
    case 'p3':
      left = resize(sharp(pixels, { ignoreIcc: true }))
      break
    case 'print':
      left = resize(sharp(Buffer.concat([source.subarray(0, 2), source.subarray(18)])))
      break
    case 'logo':
      left.flatten({ background: 'black' })
      break
    case 'hdr': {
      const start = source.indexOf(Buffer.from([255, 216, 255]), 2)
      left = resize(sharp(source.subarray(start)))
      break
    }
    case 'depth':
      left = resize(sharp(mask))
      break
    case 'apng':
      left = resize(sharp(harbor))
      break
    case 'motion':
      left = resize(sharp(ferry(1), { raw: { width: 640, height: 400, channels: 3 } }))
      break
    case 'screen':
      left = resize(sharp(await sharp(source).resize(200).jpeg({ quality: 28 }).toBuffer()))
      break
    default: {
      const note: Record<string, string> = {
        position: 'GPS  0°, 0°',
        raw: 'DNG',
        psd: '2 layers',
        bmp: 'BMP',
        large: '96 MB',
        heic: 'HEIC',
        renamed: '.jpg ?',
        sunrise: '8 bits',
      }
      const label = note[id]
      if (label) {
        const { width } = await sharp({
          text: { text: label, font: 'DejaVu Sans Bold 19' },
        }).metadata()
        left.composite([
          {
            input: Buffer.from(
              `<svg width="288" height="180" xmlns="http://www.w3.org/2000/svg"><rect x="12" y="128" width="${width + 26}" height="40" rx="8" fill="#101529"/><text x="24" y="155" font-family="DejaVu Sans" font-weight="bold" font-size="19" fill="white">${label}</text></svg>`,
            ),
          },
        ])
      }
    }
  }
  const corrected =
    id === 'fax'
      ? resize(sharp((await convert(source, { format: 'png', frame: 1, width: 300 })).bytes))
      : right
  save(`thumbs/${id}.webp`, await corrected.webp({ quality: 57 }).toBuffer())
  save(`thumbs/${id}-before.webp`, await left.webp({ quality: 50 }).toBuffer())
}

// A single card for messengers. The URL never carries a visitor's file.
const photo = readFileSync(`${output}sideways.jpg`)
const share = await sharp({
  create: { width: 1200, height: 630, channels: 3, background: '#eff2ff' },
})
  .composite([
    {
      input: Buffer.from(
        `<svg width="1200" height="630" xmlns="http://www.w3.org/2000/svg"><g font-family="DejaVu Sans" font-weight="bold" fill="#191e38"><text x="44" y="83" font-size="52">What happens when you upload this?</text><text x="44" y="578" font-size="36">Stored pixels</text><text x="616" y="578" font-size="36" fill="#503ad4">Upright web copy</text></g></svg>`,
      ),
    },
    {
      input: await sharp(photo)
        .resize(540, 380, { fit: 'contain', background: '#dce1f6' })
        .png()
        .toBuffer(),
      left: 44,
      top: 135,
    },
    {
      input: await sharp(photo).autoOrient().resize(540, 380).png().toBuffer(),
      left: 616,
      top: 135,
    },
  ])
  .jpeg({ quality: 80 })
  .toBuffer()
writeFileSync(`${site}/assets/upload-test.jpg`, share)
