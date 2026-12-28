import type { AbortOptions } from '../abort.ts'
import { type DecoderOptions, type ImageCodec, type ImageDecoder, sourceFacts } from '../codec.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { throwMissing } from '../host-globals.ts'
import type { PhotoMetadata } from '../inspect/discover.ts'
import type { Pictures } from '../inspect/pictures.ts'
import type { InspectedLayer, InspectedLayers } from '../inspect/types.ts'
import { type ImageLimits, validateImageDimensions } from '../limits.ts'
import type { ImageSource } from '../source.ts'
import { hasMergedAlpha, maximize, mergedIssue, type PsdOpened, psdCodec } from './psd.ts'
import { colorChannels, type PsdFile, readResource, resource, uint32 } from './psd-file.ts'
import { type PsdLayer, type PsdMask, readLayers } from './psd-layers.ts'
import { createPictureDecoder, mayBeOnWhite, type PsdPicture } from './psd-pixels.ts'
import { layerPlane, mergedPlanes, type Plane } from './psd-planes.ts'

/** Decode the merged picture. */
export async function createMergedDecoder(
  source: ImageSource,
  { file, start, adobe }: PsdOpened,
  options: Readonly<DecoderOptions>,
): Promise<ImageDecoder> {
  const { mode, width, height, depth } = file
  const colors = colorChannels[mode]
  const transparent = hasMergedAlpha(file, start)
  const wanted = Array.from({ length: colors + Number(transparent) }, (_, channel) => channel)
  const planes = await mergedPlanes(source, file, wanted, options)
  const alpha = transparent ? planes[colors] : undefined
  const color = planes.slice(0, colors)
  // Photoshop mixes the transparent parts with white. Not every other program does.
  const lights = mode === 'lab' ? color.slice(0, 1) : color
  // ImageMagick can write the same straight colors in the layer and the merged picture.
  // Compare one row only when white would have changed a partly transparent sample.
  async function matchesLayer(row: number, channel: number, colors: Uint8Array, cover: Uint8Array) {
    try {
      const [layer] = await readLayers(source, file, start, options)
      if (
        layer?.kind !== 'pixels' ||
        layer.left ||
        layer.top ||
        layer.width !== width ||
        layer.height !== height ||
        !layer.visible ||
        layer.opacity !== 255 ||
        layer.fill !== 255 ||
        layer.blend !== 'norm' ||
        layer.mask ||
        layer.effects ||
        layer.clipped
      )
        return false
      const samples = new Uint8Array(colors.length)
      for (const id of [channel, -1]) {
        const span = layer.channels.find((entry) => entry.id === id)
        if (!span) return false
        const plane = await layerPlane(source, span, file, file.big, options)
        try {
          await plane.read(row, 1, samples)
        } finally {
          await plane.close()
        }
        const expected = id === channel ? colors : cover
        for (let i = 0; i < samples.length; i++) if (samples[i] !== expected[i]) return false
      }
      return true
    } catch (error) {
      options.signal?.throwIfAborted()
      throwMissing(error)
      // A layer can be unreadable even when the merged picture is intact.
      if (!(error instanceof ImageError)) throw error
      return false
    }
  }
  const check = start.count === 1 && (mode === 'rgb' || mode === 'gray') && depth !== 32
  try {
    const onWhite =
      !!alpha &&
      (adobe ||
        (await mayBeOnWhite(
          lights,
          alpha,
          width,
          height,
          depth / 8,
          check ? matchesLayer : undefined,
        )))
    const picture = { width, height, mode, color, onWhite, ...(alpha ? { alpha } : {}) }
    options.signal?.throwIfAborted()
    return await createPictureDecoder(source, file, picture, options)
  } catch (error) {
    await Promise.all(planes.map((plane) => plane.close()))
    throw error
  }
}

const hasPixels = ({ mode }: PsdFile, { kind, width, height, channels }: PsdLayer): boolean =>
  kind !== 'group' &&
  // Photoshop allows no layers in black and white.
  mode !== 'bitmap' &&
  width > 0 &&
  height > 0 &&
  colorChannels[mode] > 0 &&
  Array.from({ length: colorChannels[mode] }, (_, id) => id).every((id) =>
    channels.some((channel) => channel.id === id && channel.length > 2),
  )

async function createLayerDecoder(
  source: ImageSource,
  file: PsdFile,
  layer: PsdLayer,
  limits: ImageLimits,
  options: Readonly<DecoderOptions>,
): Promise<ImageDecoder> {
  const { width, height, mask, drawnMask, channels } = layer
  const { depth, big, mode } = file
  validateImageDimensions(width, height, 1, limits)
  const open = async (id: number, size: { width: number; height: number }) => {
    const channel = channels.find((item) => item.id === id)
    return channel ? layerPlane(source, channel, { ...size, depth }, big, options) : undefined
  }
  const color: Plane[] = []
  for (let id = 0; id < colorChannels[mode]; id++) {
    const plane = await open(id, layer)
    if (plane) color.push(plane)
  }
  const alpha = await open(-1, layer)
  const openMask = async (settings: PsdMask) => {
    const { width, height } = settings.place
    // A mask can reach over the canvas, but not by any size that a file claims.
    if (width > 4 * file.width + 65_536 || height > 4 * file.height + 65_536)
      throw invalidInput(`The mask of layer ${layer.index} in this PSD has an impossible size`)
    const plane = width && height ? await open(settings.channel, settings.place) : undefined
    return { settings, ...(plane ? { plane } : {}) }
  }
  const picture: PsdPicture = {
    width,
    height,
    mode,
    color,
    onWhite: false,
    ...(alpha ? { alpha } : {}),
    ...(mask
      ? {
          masks: {
            origin: layer,
            mask: await openMask(mask),
            ...(drawnMask ? { drawn: await openMask(drawnMask) } : {}),
          },
        }
      : {}),
  }
  return createPictureDecoder(source, file, picture, options)
}

/** A picture of its own inside of the file, with the codec that opens it. */
const pictureCodec = (
  metadata: PhotoMetadata,
  createDecoder: NonNullable<ImageCodec['createDecoder']>,
): ImageCodec => ({
  ...psdCodec,
  metadata: async () => metadata,
  createDecoder,
  [sourceFacts]: { streamsRows: true, grayIsPicture: true, picture: async () => metadata },
})

const blendNames: Readonly<Record<string, string>> = {
  norm: 'normal',
  pass: 'pass-through',
  diss: 'dissolve',
  dark: 'darken',
  'mul ': 'multiply',
  idiv: 'color-burn',
  lbrn: 'linear-burn',
  dkCl: 'darker-color',
  lite: 'lighten',
  scrn: 'screen',
  'div ': 'color-dodge',
  lddg: 'linear-dodge',
  lgCl: 'lighter-color',
  over: 'overlay',
  sLit: 'soft-light',
  hLit: 'hard-light',
  vLit: 'vivid-light',
  lLit: 'linear-light',
  pLit: 'pin-light',
  hMix: 'hard-mix',
  diff: 'difference',
  smud: 'exclusion',
  fsub: 'subtract',
  fdiv: 'divide',
  'hue ': 'hue',
  'sat ': 'saturation',
  colr: 'color',
  'lum ': 'luminosity',
}

const blendName = ({ blend }: PsdLayer): string =>
  Object.hasOwn(blendNames, blend) ? (blendNames[blend] ?? blend) : 'unknown'

/** Text of the file without marks that change how other text is shown. */
function clean(value: string, length: number): string {
  const text = value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]+/gu, ' ')
    .replace(/\p{Cs}/gu, '\ufffd')
    .trim()
  const letters = Array.from(text.slice(0, 2 * length + 2))
  return letters.length > length ? `${letters.slice(0, length - 1).join('')}…` : letters.join('')
}

// Use a whole percentage when it rounds back to the stored byte.
function percent(value: number): number {
  const whole = Math.round((value * 100) / 255)
  return Math.round((whole * 255) / 100) === value ? whole : Math.round((value * 1000) / 255) / 10
}

/** Layers in one page of the list. The others are not described, so a long list costs little. */
const pageSize = 40
const nameLength = 100
const maximumGroups = 10

function groupsOf(layer: PsdLayer): string[] {
  const names: string[] = []
  for (let group = layer.group; group && names.length < maximumGroups; group = group.group)
    names.unshift(clean(group.name, nameLength))
  return names
}

async function describeLayer(
  source: ImageSource,
  layer: PsdLayer,
  dataset: number | undefined,
): Promise<InspectedLayer> {
  const { index, kind, adjustment, left, top, width, height, fill, mask, maskOff } = layer
  const { layerEffects, layerText } = await import('./psd-descriptor.ts')
  const words = layer.text && (await layerText(source, layer.text))
  const effects = layer.effects ? await layerEffects(source, layer.effects) : []
  const groups = groupsOf(layer)
  return {
    index,
    ...(dataset === undefined ? {} : { dataset }),
    name: clean(layer.name, nameLength),
    kind,
    ...(adjustment ? { adjustment } : {}),
    ...(words ? { text: clean(words, 500) } : {}),
    ...(groups.length ? { groups } : {}),
    visible: layer.visible && layer.shown,
    ...(width && height ? { x: left, y: top, width, height } : {}),
    opacity: percent(layer.opacity) / 100,
    ...(fill === 255 ? {} : { fillOpacity: percent(fill) / 100 }),
    blend: blendName(layer),
    ...(layer.clipped ? { clipped: true } : {}),
    ...(mask || maskOff ? { mask: maskOff ? 'off' : 'on' } : {}),
    ...(effects.length ? { effects } : {}),
  }
}

/** What a layer looks like only together with the others. */
async function notDrawn(source: ImageSource, layer: PsdLayer): Promise<string | undefined> {
  const { mask, drawnMask } = layer
  const { layerEffects } = await import('./psd-descriptor.ts')
  const effects = layer.effects ? await layerEffects(source, layer.effects) : []
  const parts = [
    ...(layer.opacity < 255 ? [`the opacity of ${percent(layer.opacity)}%`] : []),
    ...(layer.fill < 255 ? [`the fill opacity of ${percent(layer.fill)}%`] : []),
    ...(layer.blend === 'norm' ? [] : [`the blend mode ${blendName(layer)}`]),
    ...(layer.clipped ? ['the clipping to the layer below'] : []),
    ...(mask?.feather || drawnMask?.feather ? ['the soft edge of the mask'] : []),
    ...effects.map((effect) => `the effect ${effect}`),
  ]
  if (!parts.length) return undefined
  return `This layer is drawn alone. Not applied: ${parts.join(', ')}.`
}

function layerPicture(
  source: ImageSource,
  { file, metadata }: PsdOpened,
  layer: PsdLayer,
): ReturnType<Pictures['open']> {
  const { width, height, mask, channels } = layer
  const hasAlpha = channels.some(({ id }) => id === -1) || !!mask
  const facts: PhotoMetadata = {
    ...metadata,
    width,
    height,
    hasAlpha,
    channels: hasAlpha ? 4 : metadata.colorSpace === 'gray' ? 1 : 3,
    notDrawn: () => notDrawn(source, layer),
  }
  const codec = pictureCodec(facts, (source, limits, options = {}) =>
    createLayerDecoder(source, file, layer, limits, options),
  )
  return { source, codec, metadata: facts }
}

/** A channel without a color of its own, as gray. */
function channelPicture(
  source: ImageSource,
  { file, metadata }: PsdOpened,
  channel: number,
): ReturnType<Pictures['open']> {
  const { width, height } = file
  const facts: PhotoMetadata = { ...metadata, colorSpace: 'gray', components: 1, channels: 1 }
  const codec = pictureCodec(facts, async (source, _limits, options = {}) => {
    const color = await mergedPlanes(source, file, [channel], options)
    const picture = { width, height, mode: 'channel' as const, color, onWhite: false }
    return createPictureDecoder(source, file, picture, options)
  })
  return { source, codec, metadata: facts }
}

/** The bytes of a JPEG inside of the file. */
const part = (source: ImageSource, offset: number, size: number): ImageSource => ({
  size,
  read: (at, length, options) => source.read(offset + at, Math.min(length, size - at), options),
})

/** The small picture for file lists. It shows the whole drawing even when nothing else does. */
async function thumbnail(
  source: ImageSource,
  file: PsdFile,
  limits: ImageLimits,
  options: AbortOptions,
): Promise<ReturnType<Pictures['open']> | undefined> {
  const span = file.resources.get(resource.thumbnail)
  if (!span || span.length <= 28) return undefined
  const head = await source.read(span.offset, 28, options)
  if (uint32(head, 0) !== 1) return undefined
  const { jpegCodec } = await import('../codec-entries/jpeg.ts')
  const jpeg = part(source, span.offset + 28, span.length - 28)
  try {
    const metadata = await jpegCodec.metadata(jpeg, limits, options)
    const size = `${file.width} x ${file.height}`
    return {
      source: jpeg,
      codec: jpegCodec,
      metadata: {
        ...metadata,
        notDrawn: async () =>
          `This is a small preview from the PSD. The drawing has ${size} pixels.`,
      },
      role: 'thumbnail',
    }
  } catch {
    options.signal?.throwIfAborted()
    return undefined
  }
}

/** Channels that a printer fills with an ink of its own. Photoshop shows them, and this does not. */
async function spotColors(source: ImageSource, file: PsdFile): Promise<number> {
  const kinds = await readResource(source, file, resource.channelKinds, 65_536)
  let count = 0
  // A version, then 13 bytes for each channel after the colors. The last one is the kind.
  for (let at = 4 + 12; kinds && at < kinds.length; at += 13) if (kinds[at] === 2) count++
  return count
}

const listed = (first: number, last: number) =>
  first === last ? `"dataset" ${first}` : `"dataset" ${first} to ${last}`

/** Every picture of the file: the merged one, its thumbnail when that one is missing, the layers. */
export async function listPictures(
  source: ImageSource,
  opened: PsdOpened,
  limits: ImageLimits,
  options: Readonly<AbortOptions>,
): Promise<PhotoMetadata> {
  const { file, start, metadata } = opened
  const issue = mergedIssue(opened)
  if (file.mode === 'multichannel') {
    const pictures: Pictures = {
      count: file.channels + 1,
      open: (dataset) => channelPicture(source, opened, dataset - 1),
    }
    const unsupportedPreview = `${issue} Open each channel as a gray picture with ${listed(1, file.channels)}.`
    return { ...metadata, unsupportedPreview, pictures }
  }
  const small = issue ? await thumbnail(source, file, limits, options) : undefined
  const layers = await readLayers(source, file, start, options)
  const drawn = layers.filter((layer) => hasPixels(file, layer))
  const first = small ? 2 : 1
  const last = first + drawn.length - 1
  const numbers = new Map(drawn.map((layer, i) => [layer, first + i]))
  const listLayers = async (dataset: number): Promise<InspectedLayers> => {
    // A dataset selects the page containing its layer. Empty layers count too.
    const index = drawn[dataset - first]?.index ?? 0
    const from = index - (index % pageSize)
    const page = layers.slice(from, from + pageSize)
    const items: InspectedLayer[] = []
    for (const layer of page) items.push(await describeLayer(source, layer, numbers.get(layer)))
    const next = drawn.find(({ index }) => index >= from + page.length)
    const nextDataset = next && numbers.get(next)
    return {
      count: layers.length,
      items,
      ...(nextDataset && nextDataset > dataset ? { nextDataset } : {}),
    }
  }
  const pictures: Pictures = {
    count: last + 1,
    open(dataset) {
      const layer = drawn[dataset - first]
      if (small && dataset === 1) return small
      if (!layer) throw invalidInput('This PSD has no such picture')
      return layerPicture(source, opened, layer)
    },
    ...(layers.length ? { layers: listLayers } : {}),
  }
  const extra = file.channels - colorChannels[file.mode] - Number(hasMergedAlpha(file, start))
  const spots = Math.min(extra, await spotColors(source, file))
  const saved = extra - spots
  const missing = [
    ...(file.mode === 'duotone'
      ? ['The inks of this duotone are not applied. The picture is gray.']
      : []),
    ...(spots
      ? [`The file has ${spots} spot color channel${spots === 1 ? '' : 's'}. Not drawn.`]
      : []),
  ]
  const pages = new Set([0])
  for (const layer of drawn) pages.add(Math.floor(layer.index / pageSize))
  const white =
    !issue && !opened.adobe && hasMergedAlpha(file, start)
      ? 'The reader estimates whether partly transparent colors were mixed with white. Check them against an export from the original program.'
      : undefined
  const notes = [
    ...(white ? [white] : []),
    ...(pages.size * pageSize < layers.length
      ? [
          'Some pages of the layer list have no pixels and no dataset. Open the file in Photoshop to see those layers.',
        ]
      : []),
    ...(drawn.length
      ? [
          drawn.length === 1
            ? `The only layer with pixels is ${listed(first, last)}.`
            : `The layers with pixels are ${listed(first, last)}, from the bottom up.`,
        ]
      : []),
    ...(file.depth === 32 ? ['Values brighter than white are cut off when it is shown.'] : []),
    ...(saved ? [`It also holds ${saved} saved selection${saved === 1 ? '' : 's'}.`] : []),
    ...missing,
  ]
  const offers = [
    ...(small
      ? [
          `"dataset" 1 is a small preview of the whole drawing, ${small.metadata.width} x ${small.metadata.height} pixels.`,
        ]
      : []),
    ...notes,
  ]
  return {
    ...metadata,
    ...(white
      ? { displayNote: white, displayChange: { code: 'VALUES_TO_COLORS' as const, message: white } }
      : {}),
    ...(missing.length ? { notDrawn: async () => missing.join(' ') } : {}),
    ...(last ? { pictures } : layers.length ? { pictures: { ...pictures, count: 1 } } : {}),
    ...(issue
      ? { unsupportedPreview: [issue, ...offers, maximize].join(' ') }
      : notes.length
        ? { note: notes.join(' ') }
        : {}),
  }
}
