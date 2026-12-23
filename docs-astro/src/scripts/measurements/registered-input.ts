import {
  openRegisteredMeasurement,
  type RegisteredOptions,
} from '../../../../src/analysis/registered/index.ts'
import { invalidInput } from '../../../../src/errors.ts'
import { aperioSvsReader } from '../../../../src/scientific/readers/aperio-svs.ts'
import { bmpReader } from '../../../../src/scientific/readers/bmp.ts'
import { gsfReader } from '../../../../src/scientific/readers/gsf.ts'
import { tiffReader } from '../../../../src/scientific/readers/tiff.ts'
import { BlobSource } from '../../../../src/source.ts'

// Load the image paths in the measurement worker before selecting local files.
// Otherwise a first BMP or compressed slide can request a decoder while offline.
const decoders = Promise.all([
  import('../../../../src/codecs/bmp-pixels.ts'),
  import('../../../../src/codecs/tiff-gray-segment.ts'),
  import('../../../../src/codecs/tiff-jpeg-raster.ts'),
  import('../../../../src/codecs/jpeg2000-codestream.ts'),
  import('../../../../src/codecs/jpeg2000-decode.ts'),
])

// File names choose explicit roles only. The readers check content and companion relationships.
export async function openPair(
  files: readonly File[],
  options: RegisteredOptions = {},
  iprDigest?: string,
) {
  await decoders
  if (files.length < 1 || files.length > 4)
    throw invalidInput('Choose one BCF or one EDAX acquisition and its selected companions.')
  let primary: File | undefined,
    image: File | undefined,
    spc: File | undefined,
    ipr: File | undefined
  for (const file of files) {
    if (/\.(?:spd|bcf)$/iu.test(file.name) && !primary) primary = file
    else if (/\.(?:bmp|gsf|svs|tiff?)$/iu.test(file.name) && !image) image = file
    else if (/\.spc$/iu.test(file.name) && !spc) spc = file
    else if (/\.ipr$/iu.test(file.name) && !ipr) ipr = file
    else throw invalidInput('Duplicate role or unsupported file. Select one file per role.')
  }
  if (!primary && spc && files.length === 1) {
    primary = spc
    spc = undefined
  }
  if (!primary) throw invalidInput('Choose a BCF or SPD file, or a standalone SPC spectrum.')
  const reader =
    image &&
    (/\.bmp$/iu.test(image.name)
      ? bmpReader
      : /\.gsf$/iu.test(image.name)
        ? gsfReader
        : /\.svs$/iu.test(image.name)
          ? aperioSvsReader
          : tiffReader)
  return openRegisteredMeasurement(
    {
      kind: /\.bcf$/iu.test(primary.name) ? 'bcf' : 'edax',
      source: new BlobSource(primary),
      ...(image && reader ? { image: { reader, source: new BlobSource(image) } } : {}),
      ...(spc ? { spectrum: new BlobSource(spc) } : {}),
      ...(ipr
        ? {
            imageParameters: {
              source: new BlobSource(ipr),
              name: ipr.name,
              ...(iprDigest ? { sha256: iprDigest } : {}),
            },
          }
        : {}),
    },
    options,
  )
}
