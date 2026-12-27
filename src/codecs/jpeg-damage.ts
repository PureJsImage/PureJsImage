import type { DecodeDamage, DecoderOptions } from '../codec.ts'
import { ImageError } from '../errors.ts'
import type { JpegDamageHandler } from './jpeg-baseline.ts'

// A smaller component mixes the next block into the last rows above it.
export function mixedRows(components: readonly { verticalSampling: number }[], maximum: number) {
  let least = maximum
  for (const c of components) least = Math.min(least, c.verticalSampling)
  return Math.ceil((maximum / least - 1) / 2)
}

const show = 'Set "tolerantDecoding" to "partial" to'

const readable = (rows: number, height: number, coarse: boolean) =>
  `${rows < height ? `The first ${rows} of ${height}` : `All ${height}`} rows could be read${coarse ? ', with less detail' : ''}.`

/** Gathers what a damaged JPEG lost. Without `partial`, the error says what that would show. */
export function jpegDamage(mode: DecoderOptions['tolerantDecoding']) {
  let mixed = 0
  let first: number | undefined
  let total = 0
  let coarse = false
  let plain = false
  const report: JpegDamageHandler = (rows, height, error, what) => {
    if (rows && rows < height) rows -= mixed
    if (error) {
      const damaged =
        error instanceof ImageError &&
        (error.code === 'INVALID_INPUT' || error.code === 'TRUNCATED_INPUT')
      if (!damaged || !rows || mode === undefined) throw error
      if (mode !== 'partial') {
        const hint =
          what === 'profile'
            ? `${show} open the picture without its color profile.`
            : `${readable(rows, height, what === 'less-detail')} ${show} show them.`
        throw new ImageError(error.code, `${error.message}. ${hint}`, { cause: error })
      }
    }
    first ??= rows
    total = height
    coarse ||= what === 'less-detail'
    plain ||= what === 'profile'
    if (rows < first) first = rows
  }
  return {
    report,
    set mixed(rows: number) {
      mixed = rows
    },
    get found(): DecodeDamage | undefined {
      if (first === undefined) return undefined
      const text = [
        'The JPEG file is damaged.',
        readable(first, total, coarse),
        ...(first < total ? ['The rest may be gray.'] : []),
        'Even the rows read may be wrong.',
        ...(plain ? ['The color profile was left out.'] : []),
      ]
      return { rows: first, message: text.join(' ') }
    },
  }
}
