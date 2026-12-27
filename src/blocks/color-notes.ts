import type { ImageDecoder } from '../codec.ts'
import { inspectIccProfile } from '../codecs/icc.ts'
import type { ImageLimits } from '../limits.ts'
import { storedBits } from '../stored-bits.ts'
import { short } from './shared/words.ts'
import type { usesCodec } from './source.ts'

const names: Readonly<Record<string, string>> = {
  'display-p3': 'Display P3',
  rec2020: 'Rec. 2020',
  linear: 'linear light',
  bt709: 'the BT.709 curve',
  pq: 'PQ (HDR)',
  hlg: 'HLG (HDR)',
}

/** What became of samples with 9 to 16 bits. Pictures with other sizes need no words. */
export function depthNotes(depth: number, bits: number, stretched: boolean): string[] {
  const then =
    depth > bits
      ? `These samples have ${bits}.`
      : depth > 8 && depth < 16 && bits === 16
        ? stretched
          ? 'They were stretched to 16 bits.'
          : `The largest number is ${2 ** depth - 1}.`
        : ''
  return then ? [`The file has ${depth} bits for each sample. ${then}`] : []
}

/** What the decoder did to the colors of the file before it gave out samples. */
export async function colorNotes(
  { codec, source, metadata }: NonNullable<ReturnType<typeof usesCodec>>,
  { colorSemantics, sourceColor, execution, colorChanges = [] }: ImageDecoder,
  bits: number,
  limits: ImageLimits,
): Promise<string[]> {
  const { format, colorProfile, colorSpace = '' } = metadata
  const mode = /^(?:cmyk|ycck|cie-.*)$/u.test(colorSpace) && colorSpace.toUpperCase()
  const converted = colorSemantics?.provenance === 'decoder-converted'
  const notes: string[] = []
  // A JPEG decoder applies the profile without saying so.
  const { icc } =
    (converted || format === 'jpeg') && codec.preservedMetadata && colorProfile?.kind !== 'nclx'
      ? await codec.preservedMetadata(source, limits, { icc: true, exif: false })
      : {}
  const from = sourceColor ?? execution?.inputColorSemantics
  const curve = from?.transfer
  const origin = mode
    ? [mode]
    : converted && !icc
      ? [
          names[from?.primaries ?? ''] ?? (from?.chromaticities && 'the primaries in the file'),
          curve?.kind === 'gamma'
            ? `a gamma of ${short(curve.exponent)}`
            : names[curve?.kind ?? ''],
        ].filter(Boolean)
      : []
  const how = [
    ...(origin.length ? [`from ${origin.join(' with ')}`] : []),
    ...(icc
      ? [`with the color profile of the file (${inspectIccProfile(icc).description ?? 'no name'})`]
      : []),
  ]
  if (how.length) notes.push(`The colors were converted to sRGB ${how.join(' ')}.`)
  return [...notes, ...colorChanges, ...depthNotes(storedBits(metadata), bits, true)]
}
