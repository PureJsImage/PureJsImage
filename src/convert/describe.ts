import { throwIfAborted } from '../abort.ts'
import { sourceFacts } from '../codec.ts'
import {
  formatFacts,
  formatNames,
  isSensorData,
  knownTypes,
  readerType,
} from '../codecs/upload-formats.ts'
import { boundedHeaders, Inventory } from '../codecs/upload-metadata.ts'
import type { PhotoMetadata } from '../inspect/discover.ts'
import { photoGeometry } from '../inspect/geometry.ts'
import { imageLimits } from '../inspect/limits.ts'
import type { Change, ChangeCode, ChangeValue } from '../programs/types.ts'
import { storedBits } from '../stored-bits.ts'
import { backgroundOf, encodings, lowestQuality, smallestSide, type Written } from './encode.ts'
import { byteLimit, type ConvertRecipe, defaultQuality, isPictureFormat } from './recipe.ts'
import { dimensions, formatName, listed, plural } from './report.ts'
import { outputSize } from './size.ts'
import type { ConvertPlan, SourceDescription } from './types.ts'
import type { Description, Output, Upload, UploadOptions } from './upload.ts'

function declaration(
  declared: UploadOptions['declared'],
  format: string,
  mime: string | undefined,
) {
  const { extension, mimeType } = declared ?? {}
  const type = mimeType?.split(';', 1)[0]?.trim().toLowerCase()
  const names = formatNames(format)
  const known = type && type !== 'application/octet-stream' && type !== 'image/*'
  if (!extension && !known) return {}
  const matches = type === mime || names.some((name) => `image/${name}` === type)
  return {
    declared: {
      ...(extension && { nameMatches: names.includes(extension) }),
      ...(known && { mimeTypeMatches: matches }),
      ...(known && (matches || knownTypes.has(type)) && { mimeType: type }),
    },
  }
}

function profileName(text: string | undefined) {
  if (!text) return
  return Array.from(
    text
      .slice(0, 512)
      .replace(/[\p{C}\s]+/gu, ' ')
      .trim(),
  )
    .slice(0, 80)
    .join('')
}

function model({ colorSpace, format, chromaSubsampling }: PhotoMetadata): Inventory['model'] {
  if (colorSpace === 'gray' || colorSpace === 'grayscale' || chromaSubsampling === '400')
    return 'gray'
  if (colorSpace === 'indexed') return 'indexed'
  if (colorSpace === 'cmyk' || colorSpace === 'ycck') return 'cmyk'
  if (colorSpace === 'cie-lab' || colorSpace === 'multichannel' || isSensorData(format)) return
  return 'rgb'
}

/**
 * The first picture is the JPEG before its companions, the primary HEIF or AVIF
 * item, the largest icon, the PSD composite, or the first full TIFF page.
 * Animation frames share one canvas. A separate PNG poster and a JPEG XL
 * preview are companions. Only numbered pages and datasets select pictures.
 * A chain supplies its own inputs and has no single file to describe.
 */
async function inventory(input: Upload) {
  const job = 'plan' in input ? input.job : input.request
  const session =
    'request' in input && 'session' in input.request.from ? input.request.from.session : undefined
  const file =
    'plan' in input
      ? input.plan.file
      : session?.opened.kind === 'image'
        ? session.opened
        : undefined
  const native = session?.inspection
  const source = file?.source ?? session?.source
  const metadata = file?.metadata
  const dataset = native?.datasets.find(
    (d) => d.index === ('request' in input ? (input.request.recipe.dataset ?? 0) : 0),
  )
  const format = metadata?.format ?? native?.format?.toLowerCase()
  const width = metadata?.width ?? dataset?.width
  const height = metadata?.height ?? dataset?.height
  if (!format || !source || !width || !height) return
  const facts = new Inventory(width, height)
  const reader = boundedHeaders(source)
  const orientation = metadata?.orientation ?? dataset?.orientation
  const display = metadata ? photoGeometry(metadata) : { width, height }
  const frames = metadata?.frames ?? dataset?.frames ?? 1
  const hasAlpha = metadata?.hasAlpha ?? !!dataset?.components?.some((c) => c.kind === 'alpha')
  facts.mime = metadata?.mimeType ?? readerType(format)
  if (metadata) {
    facts.model = model(metadata)
    if (metadata.bitDepth) facts.bits = storedBits(metadata)
    const color = metadata.colorProfile
    if (color?.kind === 'icc') {
      facts.metadata.add('icc')
      facts.profile = color.description
    }
    if (color?.kind === 'nclx') facts.color(color.primaries, color.transferCharacteristics)
  } else {
    facts.bits = Number(dataset?.sampleType?.match(/\d+$/u)?.[0]) || undefined
    if (dataset?.components?.some((c) => c.kind === 'red')) facts.model = 'rgb'
    facts.pages = native?.pdf?.pageCount ?? 0
  }
  try {
    const several = !file && (native?.datasetCount ?? 0) > 1
    const bounds = 'plan' in input ? input.plan.file.limits : native?.limits
    const picture = file &&
      bounds && {
        codec: file.codec,
        limits: imageLimits(bounds, file.codec),
        metadata: file.metadata,
      }
    await formatFacts(format, facts, source, reader, several, picture)
  } catch {
    throwIfAborted(job.signal)
    facts.unchecked.add('Image tables or metadata')
  }
  throwIfAborted(job.signal)
  const { pages, layers, bits, mime, parts, unchecked, hdr, more } = facts
  const profile = profileName(facts.profile)
  const kind =
    pages > 1
      ? 'pages'
      : format === 'ico'
        ? 'sizes'
        : layers
          ? 'layers'
          : frames > 1
            ? 'animation'
            : 'still'
  const description: SourceDescription = {
    format,
    ...(mime && { mimeType: mime }),
    bytes: source.size,
    width: display.width,
    height: display.height,
    ...(metadata && { stored: { width, height } }),
    ...(orientation && { orientation }),
    kind,
    frames: kind === 'animation' ? frames : 1,
    ...(pages > 1 && { pages }),
    hasAlpha,
    ...(bits && { bitDepth: bits }),
    color: {
      ...(facts.model && { model: facts.model }),
      ...(profile && { profile }),
      ...(hdr && { hdr }),
    },
    pictures: [facts.main, ...facts.pictures],
    ...(more && { morePictures: more }),
    ...(parts.size && { parts: [...parts] }),
    metadata: [...facts.metadata],
    ...(unchecked.size && { unchecked: [...unchecked] }),
    ...declaration(job.declared, format, mime),
  }
  return { source: description, delays: facts.delays, layers }
}

type Details = Awaited<ReturnType<typeof inventory>>

const metadataNames = {
  exif: 'EXIF',
  icc: 'the ICC profile',
  xmp: 'XMP',
  iptc: 'IPTC',
  comment: 'comments',
  position: 'the GPS position',
  thumbnail: 'the thumbnail',
}

function losses(
  input: Upload,
  details: Details,
  result: Output | ConvertPlan,
  written?: Written,
): Change[] {
  const source = details?.source
  const plan = 'reads' in result
  const requested = 'plan' in input ? input.plan.recipe : input.request.recipe
  const { format, quality, lossless, range } = result.recipe
  const output = requested.format ? 'format' : 'accept'
  const limit =
    requested.maxBytes === byteLimit(requested)
      ? 'maxBytes'
      : requested.maxBase64Bytes
        ? 'maxBase64Bytes'
        : undefined
  const changes: Change[] = []
  function add(
    code: ChangeCode,
    message: string,
    loss: Change['loss'] & string,
    from?: ChangeValue,
    to?: ChangeValue,
    because?: keyof ConvertRecipe,
    possible = false,
  ) {
    changes.push({
      code,
      message,
      loss,
      ...(from !== undefined && { from }),
      ...(to !== undefined && { to }),
      ...(because && { because }),
      ...(possible && { possible: true }),
    })
  }

  const declared = source?.declared
  if (declared && (declared.nameMatches === false || declared.mimeTypeMatches === false))
    add(
      'TYPE_MISMATCH',
      'The declared file type does not match the image header.',
      'none',
      {
        ...(declared.nameMatches === false && { nameMatches: false }),
        ...(declared.mimeTypeMatches === false && { mimeTypeMatches: false }),
      },
      source?.mimeType ?? source?.format,
    )
  if (result.unchanged) return changes
  const alphaTo = requested.background ?? (format === 'gif' ? 'binary' : '#ffffff')
  const whyAlpha = requested.background ? 'background' : output
  const picture = !format || isPictureFormat(format)
  const variable = plan && !format
  const inside = (requested.fit ?? 'inside') === 'inside'
  const canShrink = !!(
    plan &&
    limit &&
    inside &&
    Math.max(result.width, result.height) > smallestSide
  )
  const canLower = !!(
    plan &&
    picture &&
    limit &&
    encodings({ recipe: requested }).some(
      (encoding) => (encoding.quality ?? 0) > (inside ? lowestQuality : 1),
    )
  )
  for (const c of result.changes) {
    const { code, message } = c
    switch (code) {
      case 'METADATA_DROPPED':
      case 'METADATA_NOT_CHECKED':
        if (!source || requested.metadata === 'basic') changes.push({ loss: 'metadata', ...c })
        break
      case 'PICTURES_DROPPED':
        if (!source) changes.push({ ...c, loss: 'pictures' })
        break
      case 'TURNED':
        add(code, message, 'none', source?.orientation, 1)
        break
      case 'FRAMES_DROPPED':
        add(
          code,
          message,
          source?.pages ? 'pictures' : 'time',
          source?.pages ?? source?.frames,
          { frame: requested.frame ?? 0 },
          requested.frame !== undefined ? 'frame' : output,
        )
        break
      case 'ALPHA_FLATTENED':
        add(
          code,
          message,
          'alpha',
          written?.seen?.partial ? 'partial' : 'transparent',
          alphaTo,
          whyAlpha,
        )
        break
      case 'PRECISION_REDUCED':
        add(
          code,
          message,
          'pixels',
          source?.bitDepth,
          format === 'png' ? (written?.seen?.bits ?? 8) : 8,
          output,
          !!(variable && requested.accept?.includes('png')),
        )
        break
      case 'VALUES_TO_COLORS':
        add(
          code,
          message,
          'color',
          Array.isArray(range) ? { low: range[0], high: range[1] } : 'values',
          requested.palette ?? (isSensorData(source?.format) ? 'sRGB' : 'grayscale'),
          requested.palette ? 'palette' : requested.range ? 'range' : undefined,
          plan && result.kind === 'values' && !Array.isArray(requested.range),
        )
        break
      case 'QUALITY_CHOSEN':
        add(
          code,
          message,
          'size',
          requested.quality ?? (format && defaultQuality[format]),
          { width: result.width, height: result.height, ...(quality !== undefined && { quality }) },
          limit,
        )
        break
      case 'SOURCE_SHORTENED':
        add(
          code,
          message,
          'pixels',
          undefined,
          undefined,
          requested.tolerantDecoding ? 'tolerantDecoding' : undefined,
        )
        break
      case 'BLANK_OUTPUT':
        add(code, message, 'none')
        break
      case 'LEVEL_USED':
        add(code, message, 'size', source?.format, 'preview')
        break
      case 'DATASETS_DROPPED':
        add(
          code,
          message,
          'pictures',
          undefined,
          requested.dataset,
          requested.dataset !== undefined ? 'dataset' : undefined,
        )
        break
      case 'PLANES_DROPPED':
      case 'PARTS_NOT_DRAWN':
        add(code, message, 'pictures')
        break
      case 'POSITION_DROPPED':
      case 'UNITS_DROPPED':
        add(code, message, 'metadata')
        break
      default:
        changes.push({ loss: 'pixels', ...c })
    }
  }

  if (source) {
    const { color, metadata, pictures, parts } = source
    if (requested.metadata !== 'basic') {
      const dropped = metadata.filter((k) => k !== 'icc' || requested.color !== 'keep')
      if (dropped.length)
        add(
          'METADATA_DROPPED',
          `Left out ${listed(dropped.map((k) => metadataNames[k]))}.`,
          'metadata',
          Object.fromEntries(dropped.map((kind) => [kind, true])),
          'none',
          requested.metadata ? 'metadata' : undefined,
        )
    }
    if (source.unchecked?.length)
      add('METADATA_NOT_CHECKED', `Could not check ${listed(source.unchecked)}.`, 'none')
    const companions = pictures.filter(
      (p) =>
        p.role !== 'main' &&
        p.role !== 'layer' &&
        p.role !== 'alpha' &&
        p.frame === undefined &&
        p.dataset === undefined,
    )
    const extra = companions.length + (details?.layers ? 0 : (source.morePictures ?? 0))
    if (extra) {
      const counts: Record<string, number> = {}
      for (const { role } of companions) counts[role] = (counts[role] ?? 0) + 1
      add(
        'PICTURES_DROPPED',
        `Left out ${plural(extra, 'picture')}${companions.length ? ` (${listed(Object.keys(counts))})` : ''}.`,
        'pictures',
        { count: extra, ...counts },
        0,
      )
    }
    if (details?.layers) {
      if (requested.dataset)
        add(
          'PICTURES_DROPPED',
          `Only dataset ${requested.dataset} was selected.`,
          'pictures',
          details.layers,
          { dataset: requested.dataset },
          'dataset',
        )
      else
        add(
          'LAYERS_MERGED',
          `Used the merged picture. The file has ${plural(details.layers, 'layer')}.`,
          'pictures',
          details.layers,
          'merged',
        )
    }
    if (parts?.includes('motion'))
      add('MOTION_DROPPED', 'Left out the motion clip.', 'time', 'motion', 'none')
    if (parts?.includes('audio'))
      add('AUDIO_DROPPED', 'Left out the audio track.', 'time', 'audio', 'none')
    if (parts?.includes('trailing-data'))
      add('PARTS_NOT_DRAWN', 'Left out bytes after the image.', 'metadata', 'trailing-data', 'none')
    if (
      'plan' in input &&
      input.plan.animated &&
      (format === 'webp' || format === 'gif') &&
      details
    ) {
      const step = format === 'gif' ? 10 : 1
      const round = (ms: number) =>
        Math.min(format === 'gif' ? 65535 : 0xffffff, Math.round(ms / step)) * step
      const delay = details.delays.find((ms) => round(ms) !== ms)
      if (delay !== undefined)
        add(
          'TIMING_ROUNDED',
          `Frame delays were rounded to ${step} ms steps.`,
          'time',
          { milliseconds: delay },
          { milliseconds: round(delay) },
          output,
        )
    }
    const whyColor = requested.color ? 'color' : undefined
    const codec = 'plan' in input ? input.plan.file.codec[sourceFacts] : undefined
    const preserve =
      codec?.deepColor &&
      !codec.normalizeDepth &&
      (source.bitDepth ?? 0) > 8 &&
      'plan' in input &&
      !input.plan.animated &&
      format === 'png' &&
      !color?.hdr &&
      !changes.some((change) => change.code === 'PRECISION_REDUCED') &&
      !requested.color
    if (picture && requested.color !== 'keep' && color && !preserve) {
      if (color.hdr)
        add('HDR_TO_SDR', 'The output shows the SDR picture.', 'color', color.hdr, 'sdr', whyColor)
      const print = color.model === 'cmyk'
      if (print || (color.profile && !/^(?:purejsimage )?srgb\b/iu.test(color.profile)))
        add(
          'COLOR_CONVERTED',
          print && !color.profile
            ? 'Converted unprofiled CMYK with the default conversion.'
            : 'Converted the colors to sRGB.',
          'color',
          color.profile ?? color.model,
          'sRGB',
          whyColor,
        )
    }
    const { region, maxPixels, ...bounds } = requested
    const crop = region && (region.width !== source.width || region.height !== source.height)
    if (source.width !== result.width || source.height !== result.height || crop) {
      const before = maxPixels && outputSize(source, bounds, backgroundOf(requested))
      const why = crop
        ? 'region'
        : maxPixels && before && before.width * before.height > maxPixels
          ? 'maxPixels'
          : requested.width
            ? 'width'
            : requested.height
              ? 'height'
              : limit
      add(
        'RESIZED',
        crop
          ? `Cropped to ${dimensions(region)} pixels at (${region.x}, ${region.y}). The output is ${dimensions(result)} pixels.`
          : `Changed the size from ${dimensions(source)} to ${dimensions(result)} pixels.`,
        'size',
        { width: source.width, height: source.height },
        { width: result.width, height: result.height },
        why,
        canShrink,
      )
    }
  }

  if (plan && picture) {
    const accepts = requested.accept ?? []
    if (
      variable &&
      (source?.bitDepth ?? 0) > 8 &&
      accepts.includes('png') &&
      !changes.some((c) => c.code === 'PRECISION_REDUCED')
    )
      add(
        'PRECISION_REDUCED',
        'The chosen format may reduce the sample depth.',
        'pixels',
        source?.bitDepth,
        8,
        'accept',
        true,
      )
    if (
      (source?.hasAlpha || !source) &&
      (requested.background ||
        format === 'jpeg' ||
        format === 'gif' ||
        (variable && accepts.some((f) => f === 'jpeg' || f === 'gif')))
    )
      add(
        'ALPHA_FLATTENED',
        'Transparent pixels may lose transparency.',
        'alpha',
        'transparent',
        variable && !requested.background ? undefined : alphaTo,
        whyAlpha,
        true,
      )
    if (result.width * result.height > 1)
      add(
        'BLANK_OUTPUT',
        'Every pixel may have the same color.',
        'none',
        undefined,
        undefined,
        undefined,
        true,
      )
    if (
      'request' in input &&
      result.kind === 'values' &&
      !changes.some((c) => c.code === 'VALUES_TO_COLORS')
    )
      add(
        'VALUES_TO_COLORS',
        'Sample values will be shown as colors.',
        'color',
        'values',
        requested.palette ?? 'grayscale',
        requested.palette ? 'palette' : requested.range ? 'range' : undefined,
        !Array.isArray(requested.range),
      )
    if (canLower || canShrink) {
      add(
        'QUALITY_CHOSEN',
        canLower && canShrink
          ? 'The byte limit may change quality or size.'
          : canLower
            ? 'The byte limit may lower the quality.'
            : 'The byte limit may reduce the output size.',
        'size',
        quality,
        undefined,
        limit,
        true,
      )
      if (canShrink && !changes.some((c) => c.code === 'RESIZED'))
        add(
          'RESIZED',
          'The byte limit may reduce the output size.',
          'size',
          { width: result.width, height: result.height },
          undefined,
          limit,
          true,
        )
    }
    if (requested.tolerantDecoding)
      add(
        'SOURCE_SHORTENED',
        'A damaged picture may be incomplete.',
        'pixels',
        undefined,
        undefined,
        'tolerantDecoding',
        true,
      )
    if (variable && !lossless && accepts.some((f) => f !== 'png'))
      add(
        'LOSSY_ENCODING',
        'The chosen format may use lossy encoding.',
        'pixels',
        undefined,
        undefined,
        'accept',
        true,
      )
  }
  if (format && !lossless && (quality !== undefined || format === 'gif'))
    add(
      'LOSSY_ENCODING',
      format === 'gif'
        ? 'GIF limits each palette to 256 colors.'
        : `Encoded a lossy ${formatName(format)} at quality ${quality}.`,
      'pixels',
      'pixels',
      { format, lossless: false, ...(quality !== undefined && { quality }) },
      requested.quality !== undefined ? 'quality' : output,
      canLower,
    )
  return changes
}

/** Read the open source once before trials. Report only what the chosen output loses. */
export async function describeSource(input: Upload): Promise<Description> {
  const details = await inventory(input)
  const source = details?.source
  return (result, written) => {
    const changes = losses(input, details, result, written)
    const report = [
      result.report.split('\n', 1)[0],
      ...(source ? [`From ${formatName(source.format)}, ${dimensions(source)} pixels.`] : []),
      ...(result.unchanged ? ['The file came back unchanged.'] : []),
      ...changes.map((c) => c.message),
    ].join('\n')
    return { ...(source && { source }), changes, report }
  }
}
