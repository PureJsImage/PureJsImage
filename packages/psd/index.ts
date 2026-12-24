import { type ConvertRecipe, ImageError, type Inspection, inspect } from 'purejsimage'
import {
  type FileInput,
  lifetime,
  type OpenOptions,
  type Picture,
  type PictureOptions,
  pictureOf,
  problemOf,
  refuseChoice,
  sourceOf,
} from '../shared/format-file.ts'

export type { FileInput, OpenOptions as PsdOptions, Picture }

type Layer = NonNullable<Inspection['layers']>['items'][number]

/** A layer or group. Its place is on the canvas and can reach over the edge. */
export interface PsdLayer extends Omit<Layer, 'index' | 'dataset'> {
  /** The number for `toImage`. 0 is the bottom of the stack. */
  readonly layer: number
  /** False for groups, adjustments and other layers that `toImage` cannot draw alone. */
  readonly hasPixels: boolean
}

export interface PsdImageOptions extends PictureOptions, Pick<ConvertRecipe, 'range'> {}

export type PsdFile = Awaited<ReturnType<typeof openPsd>>

/** Open a PSD or PSB. Call `close()` when you are done. */
export async function openPsd(input: FileInput, options: OpenOptions = {}) {
  const life = lifetime('PSD', options.signal)
  const file = await sourceOf(input, options)
  const found = await inspect(file, options)
  const ours = found.format === 'PSD' || found.format === 'PSB'
  if (!ours || !found.datasets.length) throw problemOf(found, 'PSD', ours)
  const limits = options.limits ? { limits: options.limits } : {}
  const { width = 0, height = 0 } = found.image ?? {}

  // A drawing without a merged picture can hold a small preview of it.
  const preview = found.datasets.find(({ role }) => role === 'thumbnail')?.index
  const datasets: (number | undefined)[] = []
  const layers: PsdLayer[] = []
  for (let part = found; ; ) {
    for (const { index, dataset, ...layer } of part.layers?.items ?? []) {
      layers.push({ layer: index, ...layer, hasPixels: dataset !== undefined })
      datasets.push(dataset)
    }
    const next = part.layers?.nextDataset
    if (next === undefined) break
    part = await inspect(file, { ...options, dataset: next })
  }

  function datasetOf(which: number | 'merged' | 'preview') {
    if (which === 'preview' && preview !== undefined) return preview
    if (which === 'preview')
      throw new ImageError(
        'INVALID_INPUT',
        'There is no small preview to use. Use "merged" or the number of a layer.',
      )
    if (which === 'merged') {
      if (preview === undefined) return 0
      throw new ImageError(
        'UNSUPPORTED_OPERATION',
        'This PSD has no merged picture. Save it in Photoshop with "Maximize Compatibility" on. ' +
          'Or use "preview" for the small picture in the file, or the number of a layer.',
      )
    }
    const layer = layers[which]
    if (!layer)
      throw new ImageError(
        'INVALID_INPUT',
        `This PSD has no layer ${which}. ${layers.length ? `Use a number from 0 to ${layers.length - 1}.` : 'It has only the merged picture.'}`,
      )
    const dataset = datasets[which]
    if (dataset !== undefined) return dataset
    throw new ImageError(
      'UNSUPPORTED_OPERATION',
      `Layer ${which}, "${layer.name}", has no pixels of its own. Its kind is ${layer.kind}. Choose a layer with "hasPixels".`,
    )
  }

  return {
    /** The size of the canvas. */
    width,
    height,
    /** From the bottom of the stack up. */
    layers: layers as readonly PsdLayer[],

    /** The merged picture, or one layer alone, cut to its place on the canvas. */
    async toImage(
      which: number | 'merged' | 'preview' = 'merged',
      options: PsdImageOptions = {},
    ): Promise<Picture> {
      const { signal: own, ...recipe } = options
      refuseChoice(recipe, 'layer')
      const signal = life.during(own)
      return pictureOf(file, { ...recipe, dataset: datasetOf(which) }, { ...limits, signal })
    },

    close: life.close,
  }
}

export type PsdToImageOptions = OpenOptions & Omit<PsdImageOptions, 'signal'>

/** Convert the merged picture with one call. */
export async function psdToImage(input: FileInput, options: PsdToImageOptions = {}) {
  const { signal, limits, ...recipe } = options
  const psd = await openPsd(input, {
    ...(signal ? { signal } : {}),
    ...(limits ? { limits } : {}),
  })
  try {
    return await psd.toImage('merged', recipe)
  } finally {
    psd.close()
  }
}
