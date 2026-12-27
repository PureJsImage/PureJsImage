import { throwIfAborted } from '../abort.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { inspectionLimits } from '../inspect/limits.ts'
import { namedInput } from '../inspect/source.ts'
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
  /** Names of the files beside this one that a reader found. They are not in the SHA-256. */
  readonly beside: Set<string>
}

/** `%PDF-` within the first 1024 bytes, as readers of the format accept it. */
async function isPdf(source: ImageSource, signal?: AbortSignal) {
  if (typeof TextDecoder !== 'function')
    throw unsupportedOperation('Provide TextDecoder to identify the file.')
  const head = await readExactly(source, 0, Math.min(source.size, 1032), signal ? { signal } : {})
  return new TextDecoder('latin1').decode(head).includes('%PDF-')
}

const shared = ({ name, companions }: PictureOptions) => ({
  ...(name === undefined ? {} : { name }),
  ...(companions ? { companions } : {}),
})

/** These files say where a map lies on the earth. No pixel depends on them. */
const isPosition = (name: string) =>
  /\.(?:tfw|jgw|pgw|wld|prj|(?:tiff?|jpe?g|jpe|png)w)$/iu.test(name)

/** Remember which files beside the first one a reader finds. */
function watched(files: PictureOptions['companions'], beside: Set<string>) {
  const add = (name: string) => {
    if (!isPosition(name)) beside.add(name)
  }
  if (!files || !('resolve' in files)) {
    for (const file of files ?? []) add(namedInput(file).name)
    return files
  }
  const { folders, storeContent } = files
  const companions: typeof files = {
    ...files,
    ...(folders && { folders: folders.bind(files) }),
    ...(storeContent && { storeContent: storeContent.bind(files) }),
    async resolve(request, options) {
      const found = await files.resolve(request, options)
      if (found) add(found.name ?? found.id)
      return found
    },
  }
  return companions
}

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
  const beside = new Set<string>()
  const companions = watched(local.options.companions, beside)
  return {
    // A second reader uses the file that is open already.
    host: {
      ...host,
      resolve: async (choice) => ({
        input: given,
        options: { ...choice, ...shared(local.options), ...(companions ? { companions } : {}) },
      }),
    },
    platform: await host.platform(),
    source,
    name: local.options.name ?? own,
    pdf: source.size > 8 && (await isPdf(source, signal)),
    beside,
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
