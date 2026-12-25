// Links, files and pasted text that hold a citation. Reading one fetches nothing.
import { checkCitation } from '../../../../src/cite/check.ts'
import type { Citation } from '../../../../src/cite/types.ts'
import { pack, TooLong, unpack } from '../app/pack.ts'

export interface Shared {
  /** One, or the places of an answer of `cite`. */
  readonly citations: readonly Citation[]
  /** A public address of the document. The page asks before it loads anything from there. */
  readonly address?: string
}

const mostLink = 32_768
export const mostJson = 2 ** 20
const mostAddress = 2048
const mostCitations = 64

/** Only the open web, and nothing that signs in. */
export function publicAddress(text: string): string {
  const url = text.length > mostAddress ? null : URL.parse(text.trim())
  if (url?.protocol !== 'https:' || url.username || url.password)
    throw new Error('The address of the document must start with https:// and hold no password.')
  return url.href
}

/** The part of the link from the # sign. */
export async function writeLink(citation: Citation, address?: string): Promise<string> {
  const file = address ? `&file=${encodeURIComponent(publicAddress(address))}` : ''
  const hash = `#v1=${await pack(JSON.stringify(citation))}${file}`
  if (hash.length > mostLink)
    throw new Error('This citation is too long for a link. Save it as JSON and send that.')
  return hash
}

export const holdsCitation = (hash: string) => /^#(?:v1|citation)=/u.test(hash)

/**
 * Read `#v1=` with compressed JSON, or `#citation=` with plain JSON, which a program can write with
 * `encodeURIComponent`. `&file=` can add the address of the document.
 */
export async function readLink(hash: string): Promise<Shared> {
  if (hash.length > mostLink)
    throw new Error('This link is too long. Ask for the citation as a JSON file.')
  if (!holdsCitation(hash)) throw new Error('This link holds no citation.')
  let json: string
  let address: string | undefined
  try {
    const fields = new Map(
      hash
        .slice(1)
        .split('&')
        .map((field) => {
          const [name = '', ...value] = field.split('=')
          return [name, value.join('=')]
        }),
    )
    const packed = fields.get('v1')
    json =
      packed === undefined
        ? decodeURIComponent(fields.get('citation') ?? '')
        : await unpack(packed, mostJson)
    address = decodeURIComponent(fields.get('file') ?? '')
  } catch (error) {
    if (error instanceof TooLong)
      throw new Error('This link holds more text than a citation needs.')
    throw new Error('This link is damaged. Copy the whole link and try again.')
  }
  return {
    citations: citationsOf(json),
    ...(address ? { address: publicAddress(address) } : {}),
  }
}

/** One citation, a list of them, or the whole answer of `cite`. The library checks each field. */
export function citationsOf(json: string): readonly Citation[] {
  if (json.length > mostJson) throw new Error('This text is too long for a citation.')
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    throw new Error(
      'This is not JSON. Paste the citation as cite() gave it, or a link to this page.',
    )
  }
  const inner =
    typeof value === 'object' && value !== null && 'citations' in value ? value.citations : value
  const list: readonly unknown[] = Array.isArray(inner) ? inner : [inner]
  if (!list.length) throw new Error('This answer holds no citation. Nothing was found then.')
  if (list.length > mostCitations)
    throw new Error(`Paste at most ${mostCitations} citations at a time.`)
  return list.map(checkCitation)
}

/** Pasted text: JSON, or a link to this page. */
export async function readText(text: string): Promise<Shared> {
  const plain = text.trim()
  const start = /^https?:\/\/[^#\s]+(?=#(?:v1|citation)=)/u.exec(plain)
  return start ? readLink(plain.slice(start[0].length)) : { citations: citationsOf(plain) }
}
