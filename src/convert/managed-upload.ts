import type { ImageCodec } from '../codec.ts'
import { imageExecutionPlanInput } from '../execution-plan-contract.ts'
import { imageLimits } from '../inspect/limits.ts'
import { passBytes } from '../pass-memory.ts'
import type { ImageSource } from '../source.ts'
import type { WorkingMemoryBuffer } from '../working-memory.ts'
import { type Budget, reserveHeaders, resources } from './budget.ts'
import { openPicture, type PhotoJob, type Plan } from './photo.ts'
import { fillColor, isPictureFormat } from './recipe.ts'

const MiB = 1048576
// At most eight creators and four other text fields, 256 code points
// each. An escaped ampersand takes five bytes. Include both wrappers.
export const recordBytes = 32768

// These walks run one at a time before any trial. The ordinary headers
// already include the outer cache, a crossing read and the metadata probe.
function preparation({ file, recipe }: Plan, job: PhotoJob) {
  const { size } = file.source
  const { format } = file.codec
  let tags = 0
  if (recipe.metadata === 'basic') {
    // The JPEG scan copies one EXIF, XMP and IPTC segment. Other
    // containers can have two 1 MiB blocks and a duplicate before rejection.
    // PNG also inflates XMP into a fixed buffer and a runtime output chunk.
    const packet = Math.min(size, MiB)
    tags = format === 'jpeg' ? 4 * 65536 : 4 * packet + (format === 'png' ? 2 * MiB : 0)
  }
  // JPEG copies ICC segments before assembly and can retain extended XMP.
  // PNG's largest EXIF read is already in its header term. WebP reads
  // views of its pinned file. Profile storage is in the reader's header charge.
  const describe = !job.describe
    ? 0
    : format === 'jpeg'
      ? 2 * Math.min(size, 16 * MiB) + MiB + 262144
      : 65536
  return { tags, describe }
}

// Use the same policy for the decision and for the report. Run it on
// a private recipe because a fallback changes the effective color.
export async function keptProfile(
  plan: Plan,
  job: PhotoJob,
  pass: readonly WorkingMemoryBuffer[],
  budget?: Budget,
) {
  const { file, recipe } = plan
  if (budget) {
    const headers = passBytes(pass.filter((b) => ['headers', 'decoder', 'icc'].includes(b.kind)))
    reserveHeaders(budget, headers)
    await budget[resources]?.grow(headers)
  }
  const { preparePolicy } = await import('./policy.ts')
  const { metadata, ...choice } = recipe
  const policy =
    plan.upload?.policy ??
    (await preparePolicy({
      plan: {
        ...plan,
        recipe: choice,
        size: { ...plan.size, ...(plan.size.resize && { resize: { ...plan.size.resize } }) },
      },
      job,
    }))
  if (!policy?.colorOutput) return 0
  const tags = await file.codec.preservedMetadata?.(
    file.source,
    imageLimits(file.limits, file.codec),
    { ...plan.signal, icc: true, exif: false },
  )
  return tags?.icc?.length ?? 0
}

export async function uploadBuffers(
  plan: Plan,
  job: PhotoJob,
  pass: readonly WorkingMemoryBuffer[],
  profile = 0,
) {
  const { recipe, size, file } = plan
  const basic = recipe.metadata === 'basic'
  const copies = recipe.format === 'webp' ? 1 : 2
  // APP2 headers, a padded ICCP chunk or a deflated PNG profile.
  // Allow the profile, compressed pages, assembly and the final chunk.
  const packet = profile ? Math.ceil((profile * 9) / 8) + 16384 : 0
  const tags = (basic ? recordBytes : 0) + packet
  const buffers = pass.map((b) => {
    if (!tags) return b
    if (b.kind === 'collection') return { ...b, bytes: b.bytes + copies * tags }
    if (b.kind === 'trials') return { ...b, bytes: b.bytes + 2 * tags }
    if (b.kind === 'encoder') return { ...b, bytes: b.bytes + 4 * tags }
    return b
  })
  const held = buffers.filter(
    (b) => b.kind === 'headers' || b.kind === 'previous-filters' || b.kind === 'filters',
  )
  // The WebP snapshot stays pinned for later passes, even after its decoder closes.
  const headers = passBytes(held) + (file.codec.format === 'webp' ? file.source.size : 0)
  if (profile && fillColor(recipe) && plan.hasAlpha && recipe.format !== 'jpeg')
    buffers.push({
      kind: 'decode-bands',
      bytes: 2 * file.metadata.width * 6 * 32,
      outputs: ['output'],
    })
  const encoding = passBytes(buffers)
  const walks = preparation(plan, job)
  let peak = Math.max(encoding, headers + Math.max(walks.tags, walks.describe))
  const { format } = recipe
  if (job.verify && format && isPictureFormat(format)) {
    const { width, height } = size
    const collected = buffers.find((b) => b.kind === 'collection')
    const trial = buffers.find((b) => b.kind === 'trials')
    const saved = collected ? collected.bytes / copies : trial ? (trial.bytes - 101) / 2 : 0
    const reader =
      format === 'webp'
        ? (await import('./managed-webp.ts')).webpReaderBytes(
            width,
            height,
            !!recipe.lossless ||
              file.codec.format === 'webp' ||
              plan.hasAlpha ||
              size.resize?.background === 'transparent',
            imageLimits(file.limits, file.codec),
          )
        : await (await import('./verify.ts')).verificationBytes(format, width, height)
    if (reader === undefined) return 'Choose JPEG, PNG or WebP for verification.'
    // After closing the decoder the verifier rebuilds the expected tags
    // from the original file. It still holds the encoded result.
    // verificationBytes prices four 8-bit samples. A deep PNG also
    // needs the low bytes of the two scanlines and both output bands.
    const low =
      format === 'png' && file.metadata.bitDepth === 16
        ? 8 * width * (1 + Math.min(32, height)) + 12 * 65536 * 4 + 262144
        : 0
    const decode = reader + low + 8 * packet + (tags && format === 'webp' ? saved : 0)
    peak = Math.max(peak, headers + saved + Math.max(decode, walks.tags + tags))
  }
  if (peak + tags > encoding)
    buffers.push({ kind: 'headers', bytes: peak + tags - encoding, outputs: ['output'] })
  return buffers
}

// Supply the same guarded codecs to the policy that attaches basic tags.
// The JPEG reader still uses its original registry and scale contract.
export async function prepareChecks(plan: Plan, job: PhotoJob): Promise<Plan> {
  const { budget, prepareUpload, ...ordinary } = job
  const { format } = plan.recipe
  if (job.verify && (format === 'webp' || plan.recipe.accept?.includes('webp'))) {
    const { verificationCodec } = await import('./managed-webp.ts')
    const { platform } = ordinary
    const { formats } = platform
    ordinary.platform = {
      ...platform,
      formats: {
        ...formats,
        codec: (name, route) =>
          name === 'webp' ? verificationCodec() : formats.codec(name, route),
      },
    }
  }
  // Optional MPF and motion probes can jump to the end. Report those
  // tables as unchecked rather than evicting bytes needed for the scan.
  const { file } = plan
  let input = plan
  if (job.describe && budget?.[resources]?.streamBytes && file.codec.format === 'jpeg') {
    const source: ImageSource = {
      size: file.source.size,
      async read(at, count, options) {
        if (at + count > 524288) throw new Error('Outside the pinned JPEG header')
        return file.source.read(at, count, options)
      },
    }
    input = { ...plan, file: { ...file, source } }
  }
  const upload = await prepareUpload?.({ plan: input, job: ordinary })
  return { ...plan, upload }
}

export async function attachUpload(plan: Plan, job: PhotoJob, writer?: ImageCodec) {
  const prepared = await prepareChecks(plan, job)
  const { format } = plan.recipe
  if (
    plan.file.codec.format === 'jpeg' &&
    plan.recipe.metadata === 'basic' &&
    format &&
    isPictureFormat(format)
  ) {
    const tagged = await openPicture(prepared, [format], job)
    const { context } = tagged[imageExecutionPlanInput]()
    writer = context.registry.getPixelOutput(format)?.codec
  }
  return { prepared, writer }
}
