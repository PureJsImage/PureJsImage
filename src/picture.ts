import type { OpenSelection } from './blocks/options.ts'
import { invalidInput } from './errors.ts'
import { checkKeys } from './input-keys.ts'

export const choices = [
  'page',
  'dataset',
  'at',
  'channel',
  'component',
  'frame',
  'kind',
  'stored',
  'axes',
] as const
type Choice = Pick<OpenSelection, (typeof choices)[number]>

/** One picture of a file. A path and its selection can travel together as JSON. */
export type PictureAddress<
  Input = string | URL | import('./source.ts').ImageInput,
  Options = Omit<Choice, 'at' | 'kind'> & {
    readonly at?: Readonly<Record<string, number>>
    readonly kind?: 'color'
  },
> = { readonly file: Input } & Pick<Options, Extract<keyof Options, keyof Choice>>
export type PictureInput<Input, Options = Choice> = Input | PictureAddress<Input, Options>

function addressed<Input, Options>(
  input: PictureInput<Input, Options>,
): input is PictureAddress<Input, Options> {
  return (
    typeof input === 'object' &&
    input !== null &&
    'file' in input &&
    typeof input.file !== 'function' &&
    !('read' in input)
  )
}

/**
 * The picture that an address names, over the choices of a saved program. A page and a dataset
 * exclude each other, so one takes the place of both.
 */
export const chosenPicture = (choice: Choice) => ({
  ...(choice.page === undefined && choice.dataset === undefined
    ? {}
    : { page: undefined, dataset: undefined }),
  ...choice,
})

export function splitPicture<Input, Options extends object>(
  input: PictureInput<Input, Options>,
  options: Options,
) {
  if (!addressed<Input, Options>(input)) return { file: input, options }
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Pass the options as an object.')
  const { file, ...selection } = input
  if (file === undefined || file === null) throw invalidInput('Set "file" to an image input.')
  checkKeys(selection, choices, 'picture field')
  const chosen = (value: object) => choices.find((key) => Reflect.get(value, key) !== undefined)
  const first = chosen(selection)
  const second = chosen(options)
  if (first && second)
    throw invalidInput(
      `The address sets "${first}" and the options set "${second}". Choose in one place.`,
    )
  return { file, options: first ? { ...options, ...selection } : options }
}

/** A picture whose RGB samples are available by region, even after the document closes. */
export interface DrawnPage {
  readonly width: number
  readonly height: number
  readonly dataset: import('./scientific/dataset.ts').ScientificDataset
  readonly notes: readonly {
    readonly kind: string
    readonly count: number
    readonly box: import('./pipeline.ts').CropOptions
  }[]
}

export function isDrawnPage(value: unknown): value is DrawnPage {
  return (
    typeof value === 'object' &&
    value !== null &&
    'dataset' in value &&
    typeof value.dataset === 'object' &&
    value.dataset !== null &&
    'readPlane' in value.dataset
  )
}

export function checkedTolerance(value: unknown): boolean | 'partial' {
  if (typeof value === 'boolean' || value === 'partial') return value
  throw invalidInput('Set "tolerantDecoding" to true, false or "partial".')
}
