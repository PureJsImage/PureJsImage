// Links that hold a program. Reading one runs nothing and fetches nothing.
import { recipeOfSettings } from './old-settings.ts'
import {
  emptyProgram,
  fromJson,
  isValues,
  type Program,
  plainValues,
  toJson,
  type Values,
} from './program.ts'

export interface Shared {
  readonly program: Program
  /** One of the samples of this site, by its short name. */
  readonly sample?: string
  /** An address that the reader of the link can choose to open. */
  readonly address?: string
  /** The settings of the output panel. */
  readonly recipe?: Values
}

const mostText = 32_768
const mostJson = 262_144

const toBase64 = (bytes: Uint8Array) =>
  btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')

const fromBase64 = (text: string) =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (letter) =>
    letter.charCodeAt(0),
  )

const through = (bytes: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream) =>
  new Blob([bytes]).stream().pipeThrough(stream)

async function pack(text: string) {
  const packed = through(new TextEncoder().encode(text), new CompressionStream('deflate-raw'))
  return toBase64(new Uint8Array(await new Response(packed).arrayBuffer()))
}

/** A few letters can hold gigabytes, so stop when the text gets too long. */
async function unpack(text: string) {
  const reader = through(fromBase64(text), new DecompressionStream('deflate-raw')).getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let json = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return json + decoder.decode()
    json += decoder.decode(value, { stream: true })
    if (json.length > mostJson) {
      await reader.cancel()
      throw new Error('This link holds more text than a program needs.')
    }
  }
}

/** The part of the link from the # sign. */
export async function writeLink({ program, sample, address, recipe }: Shared): Promise<string> {
  const value = {
    ...toJson(program),
    ...(sample ? { sample } : {}),
    ...(address ? { address } : {}),
    ...(recipe ? { recipe } : {}),
  }
  return `#v1=${await pack(JSON.stringify(value))}`
}

export const holdsProgram = (hash: string) => /^#(?:v1|program)=/u.test(hash)

/** What a recipe says about the file, next to what it says about the new file. */
const plane = ['dataset', 'axes', 'at', 'channel', 'frame', 'stored']

/** A recipe for `convert`, without steps. */
export function sharedOfRecipe(given: Values) {
  const { version: _version, ...fields } = plainValues(given)
  const part = (wanted: boolean) =>
    Object.fromEntries(Object.entries(fields).filter(([key]) => plane.includes(key) === wanted))
  return { program: { ...emptyProgram, open: part(true) }, recipe: part(false) }
}

function sharedOf(value: unknown): Shared {
  if (isValues(value) && !('steps' in value)) {
    // The JSON of the page that was here before had a focal point.
    if ('x' in value || 'y' in value) return sharedOfRecipe(recipeOfSettings(value))
    if ('format' in value || 'accept' in value) return sharedOfRecipe(value)
  }
  const program = fromJson(value)
  if (!isValues(value)) return { program }
  const { sample, address, recipe } = value
  if (sample !== undefined && (typeof sample !== 'string' || !/^[a-z0-9-]{1,40}$/u.test(sample)))
    throw new Error('This link names a sample that does not exist.')
  if (recipe !== undefined && !isValues(recipe))
    throw new Error('The recipe of this link must be an object.')
  if (address !== undefined) {
    const url = typeof address === 'string' ? URL.parse(address) : null
    if (url?.protocol !== 'https:' || url.username || url.password)
      throw new Error('The address in this link must start with https:// and hold no password.')
  }
  return {
    program,
    ...(typeof sample === 'string' ? { sample } : {}),
    ...(typeof address === 'string' ? { address } : {}),
    ...(isValues(recipe) ? { recipe: plainValues(recipe) } : {}),
  }
}

/**
 * Read `#v1=` with compressed JSON, or `#program=` with plain JSON, which can be written by hand.
 * `sample`, `address` and `recipe` stand in the JSON next to the steps.
 */
export async function readLink(hash: string): Promise<Shared> {
  if (hash.length > mostText)
    throw new Error('This link is too long. Save the program as a JSON file and open that.')
  const [, form, text = ''] = /^#(v1|program)=(.*)$/su.exec(hash) ?? []
  if (!form) throw new Error('This link holds no program.')
  let json: string
  try {
    json = form === 'v1' ? await unpack(text) : decodeURIComponent(text)
  } catch (error) {
    if (error instanceof Error && error.message.includes('more text')) throw error
    throw new Error('This link is damaged. Copy the whole link and try again.')
  }
  return parseShared(json)
}

/** Read a JSON file or pasted text. */
export function parseShared(json: string): Shared {
  if (json.length > mostJson) throw new Error('This text is too long for a program.')
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    throw new Error('This is not JSON. Paste a link or a program such as { "steps": [] }.')
  }
  return sharedOf(value)
}
