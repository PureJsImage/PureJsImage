// Examples of the docs as links that open in the playground. The tests run each one.
type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }
type Values = Readonly<Record<string, Json>>

export interface OpenProgram {
  /** One of the examples of the playground. Its file is loaded after a click. */
  readonly sample: 'docs' | 'galaxy' | 'leica' | 'nuclei'
  readonly open?: Values
  readonly steps: readonly Values[]
  readonly recipe?: Values
}

/** A link that a person can read. Nothing after # reaches a server. */
export const playgroundLink = (program: OpenProgram) =>
  `/playground/#program=${encodeURIComponent(JSON.stringify(program))}`

const jpeg = (quality: number, size: Values = {}): Values => ({ format: 'jpeg', ...size, quality })

/** The examples of the API pages, with the same numbers. */
export const methodPrograms: Readonly<Record<string, OpenProgram>> = {
  resize: { sample: 'docs', steps: [], recipe: jpeg(82, { width: 480, height: 320 }) },
  crop: {
    sample: 'docs',
    steps: [{ region: { x: 380, y: 252, width: 640, height: 360 } }],
    recipe: jpeg(90),
  },
  jpeg: { sample: 'docs', steps: [], recipe: jpeg(82, { width: 350 }) },
  png: { sample: 'docs', steps: [], recipe: { format: 'png', width: 175 } },
  webp: { sample: 'docs', steps: [], recipe: { format: 'webp', width: 350, quality: 80 } },
  avif: {
    sample: 'docs',
    steps: [],
    recipe: { format: 'avif', width: 96, height: 64, fit: 'cover', quality: 72 },
  },
  'to-blob': { sample: 'docs', steps: [], recipe: jpeg(80, { width: 350 }) },
}

interface Block {
  readonly name: string
  readonly example: readonly Values[]
}
/** The example of a block. Most of them suit any photo. */
export function blockProgram({ name, example }: Block): OpenProgram {
  if (name === 'project')
    return { sample: 'leica', open: { at: { channel: 2, z: 'all' } }, steps: example }
  return { sample: 'galaxy', steps: example }
}
