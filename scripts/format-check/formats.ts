import { psdCodec } from '../../src/codec-entries/psd.ts'
import { openPsd } from '../../src/codecs/psd.ts'
import { readPsdFile, readResource, resource, unicodeString } from '../../src/codecs/psd-file.ts'
import { listPictures } from '../../src/codecs/psd-pictures.ts'
import { defaultImageLimits } from '../../src/limits.ts'
import { openPdf } from '../../src/readers/pdf.ts'
import { dngReader } from '../../src/scientific/readers/dng.ts'
import { exrReader } from '../../src/scientific/readers/exr.ts'
import { jp2Reader } from '../../src/scientific/readers/jp2.ts'
import { MemorySource } from '../../src/source.ts'
import type { Oracle } from './oracle.ts'
import { picture, planes, type Reader, scientific } from './pixels.ts'

export interface Format {
  extensions: string[]
  family: string
  required: string[]
  emptyInventory?: string
  guide: string
  manifest: string[]
  claims: string
  tests: Record<string, Record<string, string>>
  review: { date: string; plan: string; clear: boolean }
  read: Reader
  missing: RegExp
  huge: () => Promise<Uint8Array>
  writer: (o: Oracle) => Promise<string>
  compare: (o: Oracle) => Promise<void>
}
// Reviewers who did not write the code cleared all five formats on this day.
const cleared = {
  date: '2026-12-23',
  plan: 'docs/architecture/find-compare-read.md#last-outside-review',
  clear: true,
}

async function resizeHeader(path: string, at: number, little = false) {
  const { readFileSync } = await import('node:fs')
  const bytes = readFileSync(`tests/fixtures/${path}`)
  new DataView(bytes.buffer, bytes.byteOffset, bytes.length).setUint32(at, 999999999, little)
  return bytes
}

export const formats: Record<string, Format> = {
  psd: {
    extensions: ['psd', 'psb'],
    family: 'psd',
    required: ['ImageMagick psd', 'ImageMagick layer'],
    guide: 'docs/psd.md',
    manifest: ['psd'],
    claims: 'ffc2a96871d6f61c172aa37b81632f46a556a84d1d85e4434247c81eefb55ebb',
    review: cleared,
    async *read(file) {
      const source = new MemorySource(file)
      const opened = await openPsd(source, defaultImageLimits)
      const { pictures, unsupportedPreview } = await listPictures(
        source,
        opened,
        defaultImageLimits,
        {},
      )
      if (!unsupportedPreview) yield* picture(psdCodec, file)
      if (pictures) {
        for (let i = 1; i < pictures.count; i++) {
          const item = pictures.open(i)
          if (item.role === 'thumbnail') continue
          for await (const layer of picture(item.codec, file)) yield { ...layer, name: 'layer' }
          return
        }
      }
      if (unsupportedPreview) yield* picture(psdCodec, file)
    },
    missing: /no merged picture|no colors for them/i,
    huge: () => resizeHeader('psd/32bit5x5.psb', 18),
    async writer({ bytes }) {
      const source = new MemorySource(bytes)
      const file = await readPsdFile(source, defaultImageLimits, {})
      const version = await readResource(source, file, resource.version, 65536)
      if (version) return unicodeString(version, 5)
      const xml = await readResource(source, file, resource.xmp, 4 << 20)
      return new TextDecoder().decode(xml).match(/xmp:CreatorTool[="> ]+([^"<]+)/u)?.[1] ?? ''
    },
    compare: (o) => o.psd(),
    tests: {
      psd: {
        ...Object.fromEntries(
          ['PSD', 'PSB'].flatMap((kind) =>
            [8, 16, 32].flatMap((bits) =>
              [0, 1, 2, 3].map((compression) => {
                const title = `${kind} with ${bits} bits and compression ${compression}`
                return [title, `reads ${title}`]
              }),
            ),
          ),
        ),
        'ZIP per channel': 'reads separate ZIP streams in a merged PSD or PSB',
        'bitmap, gray, duotone, indexed':
          'reads black and white, gray, duotone and indexed pictures',
        CMYK: 'reads CMYK, where 0 is the full ink',
        Lab: 'reads the Lab colors of Photoshop',
        multichannel: 'refuses separate channels as one picture and opens each of them',
        alpha: 'tells transparency apart from a saved selection',
        metadata: 'gives resolution, profile, EXIF and XMP to the paths of other pictures',
        preview: 'offers the small preview of a file from Photoshop',
      },
      'psd-layers': {
        groups: 'lists names, places, groups and kinds from the bottom up',
        masks: 'opens a layer alone with its transparency and its mask',
        effects: 'reads the effects of old files',
        pagination: 'lists 5,000 layers in pages and reads little of the file',
        PSB: 'opens layers of a 32-bit PSB, which use ZIP with prediction',
      },
    },
  },
  dng: {
    extensions: ['dng'],
    family: 'dng',
    required: ['sensor', 'DNG development'],
    guide: 'docs/dng.md',
    manifest: ['purejsimage/dng'],
    claims: '353919c72dc2daf95333de5e2ed7418fcc8a859f4b1c58743d23ed03e952b376',
    review: cleared,
    read: (file) => scientific(dngReader, file),
    missing: /DNG.*(?:compression|opcode|pattern).*unsupported/i,
    huge: () => resizeHeader('dng/sensor.dng', 18, true),
    async writer(o) {
      const [software, maker] = o
        .python(
          'import tifffile as t; p=t.TiffFile(path).pages[0]; print(p.software or ""); print(p.tags.valueof(271) or "")',
        )
        .toString()
        .split('\n')
      // Several phones use the same writer. Some cameras store only a firmware version.
      return software && !/^\s*v?[\d.]+\s*$/iu.test(software) ? software : (maker ?? '')
    },
    compare: (o) => o.dng(),
    tests: {
      'scientific-dng': {
        exposure: 'uses a smaller matching preview to guide exposure and ignores a reversed one',
        clipping: 'clips samples above white before interpolating nearby colors',
        vignette: 'corrects radial shading in linear light before the default crop',
        Bayer: 'keeps sensor coordinates, levels and stored samples',
        preview: 'uses a full camera JPEG and lets the caller choose raw development',
        packed: 'limits reads of large uncompressed strips and preserves packed 12-bit samples',
        lossless: 'reads two interleaved predictors and retains unsigned samples',
        Deflate: 'undoes a floating point predictor and keeps the raw float',
        JXL: 'reads JPEG XL at its stored precision',
        'lossy JPEG': 'keeps all three lossy LinearRaw planes equal to an independent JPEG decode',
        LinearRaw: 'keeps neutral LinearRaw gray under two illuminants and forward matrices',
        development:
          'applies black and white, gain, crop and orientation and reports a skipped correction',
        opcodes:
          'linearizes before black subtraction and replaces a flagged pixel before an identity warp',
      },
    },
  },
  openexr: {
    extensions: ['exr'],
    family: 'exr',
    required: [
      'OpenEXR float32',
      'OpenEXR uint32',
      'OpenEXRCore BY',
      'OpenEXRCore RY',
      'OpenEXRCore Y',
    ],
    guide: 'docs/openexr.md',
    manifest: ['purejsimage/exr'],
    claims: '1826ddb1d785e004ab6144e2f53050875ea8840b8b3a80471855090a6e6f24e7',
    review: cleared,
    read: (file) => scientific(exrReader, file),
    missing: /deep|DWAA|DWAB/i,
    huge: () => resizeHeader('exr/rgb.exr', 95, true),
    writer: async (o) => o.exrWriter(),
    compare: (o) => o.exr(),
    tests: {
      'scientific-exr': {
        'HALF, FLOAT, UINT, raw, RLE, ZIP, ZIPS, PIZ, PXR24, B44 and B44A':
          'matches every sample decoded by OpenEXR for eight compression methods and three types',
        subsampling:
          'keeps names, data coordinates, UINT, nonfinite FLOAT and the smaller HALF grid',
        multipart: 'keeps parts distinct and asks for a dataset for repeated names',
        'tiles, mipmaps and ripmaps': 'reads the requested mipmap or ripmap level',
        RGB: 'clips at linear white and reports the display choice',
        alpha: 'unpremultiplies the preview and leaves scientific alpha and color alone',
      },
    },
  },
  htj2k: {
    extensions: ['jph', 'jhc', 'j2c', 'j2k'],
    family: 'htj2k',
    required: ['OpenJPEG reversible', 'OpenJPEG irreversible'],
    guide: 'docs/htj2k.md',
    manifest: ['purejsimage/jp2', 'jpeg2000'],
    claims: '60f903d2c1be7bde19c2931505c9fc315d4f506900c2c46cb3a17f3ac89742f6',
    review: cleared,
    read: (file) => scientific(jp2Reader, file),
    missing: /Part 2|mixed blocks/i,
    huge: () => resizeHeader('htj2k/tiny.jhc', 8),
    writer: async (o) => o.htWriter(),
    compare: (o) => o.ht(),
    tests: {
      'jpeg2000-ht': {
        lossless: 'reconstructs lossless HT tiles and crops across both tile boundaries',
        JPH: 'reads JPH, a CPF profile and a reduced resolution',
        lossy: 'matches OpenJPEG 2.5.4 within one on irreversible RGB samples',
        signed: 'keeps the original 12-bit signed samples',
        gray: 'decodes the one-bit low band without decomposition',
        RGBA: 'keeps the fourth component in the raw HTJ2K decoder',
        YCbCr: 'uses subsampled chroma when the JPH color is unknown',
        mixed: 'selects MQ or HT coding for each tile',
      },
      'dicom-codestream': {
        RPCL: 'checks HT coding and RPCL before accepting a .202 frame',
        lossy: 'allows irreversible frames only under .203 and matches OpenJPEG within one',
      },
    },
  },
  pdf: {
    extensions: ['pdf'],
    family: 'pdf',
    emptyInventory: 'Poppler inventory',
    required: [
      'Poppler inventory',
      'pdfimages lossless',
      'pdfimages jpeg',
      'pdfimages jpx',
      'pdftoppm',
      'alpha',
    ],
    guide: 'docs/pdf.md',
    manifest: [],
    claims: '8c27e5e615ae2076f320ed5dc469de6c81075761e54f3f57a7b2a6e819f12f03',
    review: cleared,
    async *read(file) {
      const pdf = await openPdf(file)
      if (!pdf.pictures.length && pdf.report.pages[0]?.unsupported) await pdf.select({ page: 1 })
      if (pdf.pictures.length) yield* planes(await pdf.select({ dataset: 0 }), 'figure')
      const scan = pdf.report.pages.find((p) => p.scan)
      if (scan) yield* planes(await pdf.select({ page: scan.page }), 'scan')
    },
    missing: /password|unsupported color space/i,
    async huge() {
      const { pdf, gray } = await import('../../tests/helpers/pdf.ts')
      return pdf(undefined, gray('a').replace('Width 2', 'Width 999999999'))
    },
    writer: async (o) => o.pdfInfo().match(/^Producer:[ \t]*(.+)$/mu)?.[1] ?? '',
    compare: (o) => o.pdf(),
    tests: {
      jbig2: {
        files: 'reads sequential and random access pages and finds the last stripe',
        refinement: 'matches the Poppler text mask with two arithmetic dictionaries and refinement',
        Huffman: 'reads Huffman symbols, a custom height table, refinement and aggregation',
        patterns: 'reconstructs Gray code planes and places patterns on a grid',
        MMR: 'copies the changing elements of a wide MMR reference row',
      },
      pdf: {
        scan: 'shares the PDF choice across public readers and preserves rotation and hidden OCR',
        layers: 'composes strips, nested forms, inline images and masks',
        alpha: 'keeps the transparency of a figure with a mask',
        background: 'puts a figure with a mask on a color in JPEG and PNG',
        streams: 'unpacks samples, indexed color, tints and PDF stream filters',
        updates: 'honors the last update and recovers damaged tables',
        encryption:
          'checks an empty user password and returns permission flags for revisions 2 through 6',
        objects: 'opens object streams with and without a hybrid table',
        'CMYK JPX': 'undoes the lossy JPX transform on three inks and keeps black',
        Lab: 'adapts Lab figures from the declared white point',
        gray: 'applies the PDF decode array to a gray JPEG',
        edges: 'uses the last visible JPEG samples at the right and bottom of a PDF figure',
        JPEG: 'reads adjacent JPEG regions and a smaller level without mixing rows',
        CCITT: 'reads Group 3 fax rows with and without line markers',
        color: 'converts calibrated colors and solid inks and rejects an invalid white point',
        JBIG2: 'uses shared JBIG2 symbols in figures and packed page masks',
      },
      'pdf-figure-region': {
        place: 'counts from the top left corner of the page as a viewer shows it',
      },
      'pdf-levels': {
        mean: 'gives the mean of the full page at each smaller size',
        layers:
          'turns a smaller page and keeps JPEG layers, colors for transparent and coarse layers right',
        copies: 'compares a large scan at a smaller size and still finds a clipping of it',
      },
    },
  },
}
