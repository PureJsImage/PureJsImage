import { invalidInput } from '../errors.ts'
import type { CropOptions } from '../pipeline.ts'
import { arrange } from '../view/arrange.ts'
import { modelSize, type SizeOptions, tokensOf } from '../view/model-sizes.ts'
import { Viewer } from '../view/open-view.ts'
import { partOf } from '../view/part.ts'
import { quoted } from './choose.ts'
import type { OpenedFile } from './host.ts'
import { mostPixels, pixelsOf } from './pixels.ts'
import type { Citation, CitedPicture, CitedPixels, PictureChoice, PictureOptions } from './types.ts'

export interface SeenPart {
  readonly size: Citation['size']
  readonly region: CropOptions
  readonly pixels: CitedPixels | undefined
  readonly range: Citation['range']
  readonly picture: CitedPicture
  readonly overviewTokens: number
  readonly warning?: string | undefined
  readonly notes: readonly string[]
  /** Set when the reader used more files than the one with the SHA-256. */
  readonly more: string | undefined
}

/** What the whole picture costs without a limit of the caller. */
export function overview({ width, height }: Citation['size'], options: SizeOptions) {
  const size = modelSize(options.for === undefined ? {} : { for: options.for })
  const plan = arrange({ x: 0, y: 0, width, height }, size)
  return tokensOf(plan.width, plan.height, size)
}

/** The size of a picture and one part of it, for every file that is no drawn PDF page. */
export async function lookAt(
  { host, platform, name, beside }: OpenedFile,
  choice: PictureChoice,
  region: Readonly<CropOptions> | undefined,
  options: PictureOptions,
  range?: Citation['range'],
): Promise<SeenPart> {
  const { for: model, maxEdge, maxTokens, limits, signal, format } = options
  const viewer = await Viewer.open(
    host,
    {
      ...choice,
      ...(options.tolerantDecoding === undefined
        ? {}
        : { tolerantDecoding: options.tolerantDecoding }),
      ...(name === undefined ? {} : { name }),
      ...(model === undefined ? {} : { for: model }),
      ...(maxEdge === undefined ? {} : { maxEdge }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(limits ? { limits } : {}),
      ...(signal ? { signal } : {}),
      ...(range ? { range } : {}),
    },
    false,
  )
  try {
    const { width, height } = viewer.grid
    if (region && (region.x >= width || region.y >= height))
      throw invalidInput(
        `The part starts at ${region.x}, ${region.y}, outside of this picture of ${width} x ${height} pixels.`,
      )
    const part = region ? partOf(region, viewer.grid) : { x: 0, y: 0, width, height }
    const seen = await viewer.picture(part, format)
    const small = part.width * part.height <= mostPixels
    let pixels: CitedPixels | undefined
    if (small) {
      const { data, channels } = await viewer.colors(part)
      const rgb = channels === 3 ? data : threeOf(data)
      pixels = pixelsOf({ width: part.width, height: part.height, data: rgb }, platform.sha256)
    }
    const first = seen.fromFile(part.x, part.y) ?? { x: 0, y: 0 }
    const last = seen.fromFile(part.x + part.width - 1, part.y + part.height - 1) ?? {
      x: seen.width - 1,
      y: seen.height - 1,
    }
    const { toFile, fromFile, bytes, mimeType, tokens, shows, position } = seen
    // Adjacent 64-bit integers can round to the same end of the display range.
    const span = viewer.range
    const flat = span && span[0] === span[1]
    const [other] = beside
    const more =
      other === undefined
        ? undefined
        : `The reader also used other files, such as ${quoted(other)}. The SHA-256 is only the one of the file that was opened.`
    return {
      size: { width, height },
      region: part,
      pixels,
      range: flat ? undefined : span,
      more,
      overviewTokens: overview({ width, height }, options),
      warning: viewer.warnings[0],
      notes: [
        ...viewer.notesAt(part),
        ...(flat
          ? [
              'Black and white round to the same number. Check the stored samples before using this picture.',
            ]
          : []),
        ...(more === undefined ? [] : [more]),
        ...(small ? [] : ['This part is too large for a check of its pixels.']),
      ],
      picture: Object.freeze({
        bytes,
        mimeType,
        width: seen.width,
        height: seen.height,
        tokens,
        place: {
          x: Math.min(first.x, last.x),
          y: Math.min(first.y, last.y),
          width: Math.abs(last.x - first.x) + 1,
          height: Math.abs(last.y - first.y) + 1,
        },
        shows: seen.scale > 1 ? `${shows} ${seen.hidden}` : shows,
        position,
        toFile(x: number, y: number) {
          const at = toFile(x, y)
          return { x: at.x, y: at.y }
        },
        fromFile,
      }),
    }
  } finally {
    await viewer.close()
  }
}

function threeOf(gray: Uint8Array) {
  const rgb = new Uint8Array(3 * gray.length)
  for (let i = 0, to = 0; i < gray.length; i++, to += 3)
    rgb[to] = rgb[to + 1] = rgb[to + 2] = gray[i] ?? 0
  return rgb
}
