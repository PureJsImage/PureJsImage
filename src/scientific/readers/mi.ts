import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { decoderFor } from '../../host-globals.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { heightField } from './surface-array.ts'

export const miReaderDescriptor = instrument('mi', 'Molecular Imaging MI', ['mi'], '1.1.0')
export const miReader = arrayReader(
  miReaderDescriptor,
  (b) => /^fileType +Image/u.test(decoderFor().decode(b)),
  (bytes) => {
    const header = decoderFor('latin1').decode(bytes.subarray(0, 65536))
    const end = /^data +BINARY(_32)?\r?\n/mu.exec(header)
    if (!end) throw unsupportedOperation('Expected MI BINARY or BINARY_32')
    const fields = header.slice(0, end.index)
    const [scan, topography] = fields.split(/^bufferLabel +/mu, 2)
    if (
      !scan ||
      !topography ||
      !/^Topography *\r?\n/u.test(topography) ||
      !/^bufferUnit +um *\r?$/mu.test(topography)
    )
      throw unsupportedOperation('Expected a first MI topography buffer in µm')
    const number = (key: string, s = scan) =>
      Number(new RegExp(`^${key} +([^\\s]+)`, 'mu').exec(s)?.[1])
    const w = number('xPixels')
    const h = number('yPixels')
    const data = bytes.subarray(end.index + end[0].length)
    const is32 = !!end[1]
    const range = number('bufferRange', topography)
    if (!(range > 0)) throw invalidInput('Invalid MI buffer range')

    // Keysight's compact image exports omit field size and scan direction.
    // Their accompanying images confirm bottom-up storage (Zenodo 60434).
    const speed = number('scanSpeed')
    const compact =
      Number.isFinite(speed) &&
      speed > 0 &&
      scan
        .trimEnd()
        .split(/\r?\n/u)
        .every((line) => /^(?:fileType|xPixels|yPixels|scanSpeed) +/u.test(line))
    if (compact) {
      const count = fields.match(/^bufferLabel +/gmu)?.length ?? 0
      if (data.byteLength !== count * sampleCount(w, h) * (is32 ? 4 : 2))
        throw invalidInput('Inconsistent MI buffer lengths')
    } else if (!/^scanUp +TRUE *\r?$/mu.test(scan)) {
      throw unsupportedOperation('Expected a scan-up or compact MI image')
    }
    return heightField(
      w,
      h,
      compact ? undefined : (number('xLength') * 1e6) / w,
      compact ? undefined : (number('yLength') * 1e6) / h,
      'µm',
      data,
      is32 ? 'int32' : 'int16',
      range / (is32 ? 2147483648 : 32768),
      'bottom-up',
    )
  },
)
