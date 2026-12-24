import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { inspectionLimits } from '../inspect/limits.ts'
import { resolveLimits } from '../limits.ts'
import { createImageSource, type ImageSource, readExactly, withSourceSession } from '../source.ts'
import { hashSourceWith, IncrementalSha256 } from '../source-identity.ts'
import type { OpenInput } from '../view/open-file.ts'
import type { Citation, PictureOptions } from './types.ts'

/** How a runtime opens an input. */
export type Host = Omit<OpenInput, 'select'>

export interface OpenedFile {
  readonly host: Host
  readonly platform: FormatPlatform
  readonly source: ImageSource
  readonly name: string | undefined
  readonly pdf: boolean
}

/** `%PDF-` within the first 1024 bytes, as readers of the format accept it. */
async function isPdf(source: ImageSource, signal?: AbortSignal) {
  const head = await readExactly(source, 0, Math.min(source.size, 1032), signal ? { signal } : {})
  return new TextDecoder('latin1').decode(head).includes('%PDF-')
}

const shared = ({ name, companions }: PictureOptions) => ({
  ...(name === undefined ? {} : { name }),
  ...(companions ? { companions } : {}),
})

/** Look at a file before choosing how to read it. */
export async function openFile(host: Host, options: PictureOptions): Promise<OpenedFile> {
  const { limits, signal } = options
  throwIfAborted(signal)
  const local = await host.resolve({
    ...shared(options),
    ...(limits ? { limits } : {}),
    ...(signal ? { signal } : {}),
  })
  const given = local.input
  // A drawn page is a picture without its file, so nothing could open it again.
  if (typeof given === 'object' && 'openSession' in given)
    throw invalidInput('Pass the PDF itself with a "page". A drawn page does not hold its file.')
  const source = await createImageSource(
    given,
    resolveLimits({ maxInputBytes: Number.MAX_SAFE_INTEGER }),
    signal ? { signal } : {},
  )
  const own = typeof File === 'function' && given instanceof File ? given.name : undefined
  return {
    // A second reader uses the file that is open already.
    host: {
      ...host,
      resolve: async (choice) => ({
        input: given,
        options: { ...choice, ...shared(local.options) },
      }),
    },
    platform: await host.platform(),
    source,
    name: local.options.name ?? own,
    pdf: source.size > 8 && (await isPdf(source, signal)),
  }
}

/** The SHA-256 of all bytes. */
export async function identify(
  { source, platform, name }: OpenedFile,
  signal?: AbortSignal,
): Promise<Citation['file']> {
  const hash = platform.sha256?.() ?? new IncrementalSha256()
  const { digest } = await withSourceSession(source, () =>
    hashSourceWith(hash, source, signal ? { signal } : {}),
  )
  return { ...(name ? { name: name.slice(0, 1024) } : {}), bytes: source.size, sha256: digest }
}

/** A PDF is read as a whole, so its bytes are hashed and parsed without a second read. */
export async function readAll({ source }: OpenedFile, options: PictureOptions) {
  const most = Math.min(256 * 2 ** 20, inspectionLimits(options.limits).maxInputBytes)
  if (source.size > most)
    throw invalidInput(
      `This PDF has ${source.size} bytes and the limit is ${most}. Split the PDF first.`,
    )
  const { signal } = options
  return withSourceSession(source, () =>
    readExactly(source, 0, source.size, signal ? { signal } : {}),
  )
}
