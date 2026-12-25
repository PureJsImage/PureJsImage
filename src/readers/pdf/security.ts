import { unsupportedOperation } from '../../errors.ts'
import { bad, type Dict, dict, hex, integer, name, type Stream, type Value } from './syntax.ts'

export interface Security {
  permissions: number
  decrypt(s: Pick<Stream, 'id' | 'gen'>, b: Uint8Array, isString?: boolean): Promise<Uint8Array>
}
function join(...parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
const shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21]
const constants = Int32Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296),
)
// Only the legacy PDF handler uses MD5 and RC4.
function md5(input: Uint8Array) {
  const bytes = new Uint8Array(Math.ceil((input.length + 9) / 64) * 64)
  bytes.set(input)
  bytes[input.length] = 128
  const view = new DataView(bytes.buffer)
  view.setUint32(bytes.length - 8, input.length * 8, true)
  let h0 = 0x67452301,
    h1 = 0xefcdab89,
    h2 = 0x98badcfe,
    h3 = 0x10325476
  for (let start = 0; start < bytes.length; start += 64) {
    let a = h0,
      b = h1,
      c = h2,
      d = h3
    for (let i = 0; i < 64; i++) {
      const f =
        i < 16
          ? (b & c) | (~b & d)
          : i < 32
            ? (b & d) | (c & ~d)
            : i < 48
              ? b ^ c ^ d
              : c ^ (b | ~d)
      const j = (i < 16 ? i : i < 32 ? 5 * i + 1 : i < 48 ? 3 * i + 5 : 7 * i) & 15
      const x = a + f + (constants[i] ?? 0) + view.getUint32(start + j * 4, true),
        k = shifts[(i >> 4) * 4 + (i & 3)] ?? 0
      a = d
      d = c
      c = b
      b = (b + ((x << k) | (x >>> (32 - k)))) | 0
    }
    h0 = (h0 + a) | 0
    h1 = (h1 + b) | 0
    h2 = (h2 + c) | 0
    h3 = (h3 + d) | 0
  }
  const result = new DataView(new ArrayBuffer(16))
  for (const [i, v] of [h0, h1, h2, h3].entries()) result.setUint32(i * 4, v, true)
  return new Uint8Array(result.buffer)
}
function rc4(key: Uint8Array, input: Uint8Array) {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i)
  let j = 0
  for (let i = 0; i < 256; i++) {
    j = (j + (s[i] ?? 0) + (key[i % key.length] ?? 0)) & 255
    const v = s[i] ?? 0
    s[i] = s[j] ?? 0
    s[j] = v
  }
  j = 0
  const out = new Uint8Array(input.length)
  for (let k = 0; k < input.length; k++) {
    const i = (k + 1) & 255
    j = (j + (s[i] ?? 0)) & 255
    const v = s[i] ?? 0
    s[i] = s[j] ?? 0
    s[j] = v
    out[k] = (input[k] ?? 0) ^ (s[(v + (s[i] ?? 0)) & 255] ?? 0)
  }
  return out
}
function bytes(v: Value | undefined, n?: number) {
  if (!(v instanceof Uint8Array) || (n !== undefined && v.length !== n) || v.length > 1024) bad()
  return v
}
function check(actual: Uint8Array, user: Uint8Array) {
  let mismatch = 0
  for (let i = 0; i < actual.length; i++) mismatch |= (actual[i] ?? 0) ^ (user[i] ?? 0)
  if (mismatch)
    throw unsupportedOperation(
      'This PDF needs a password. Open it in a PDF program and save a copy without a password.',
    )
}
async function aes(
  key: Uint8Array,
  iv: Uint8Array,
  b: Uint8Array,
  mode: 'hash' | 'raw' | 'stream',
) {
  const k = await crypto.subtle.importKey('raw', Uint8Array.from(key), 'AES-CBC', false, [
    'encrypt',
    'decrypt',
  ])
  const algorithm = { name: 'AES-CBC', iv: Uint8Array.from(iv) }
  if (mode === 'hash')
    return new Uint8Array(await crypto.subtle.encrypt(algorithm, k, Uint8Array.from(b))).subarray(
      0,
      b.length,
    )
  // Web Crypto checks padding. The file key and permissions have no padding.
  const data =
    mode === 'raw'
      ? join(
          b,
          new Uint8Array(
            await crypto.subtle.encrypt(
              { ...algorithm, iv: Uint8Array.from(b.subarray(-16)) },
              k,
              new Uint8Array(),
            ),
          ),
        )
      : Uint8Array.from(b)
  return new Uint8Array(await crypto.subtle.decrypt(algorithm, k, data))
}
async function modernHash(salt: Uint8Array, revision: number) {
  let k = new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(salt)))
  if (revision === 5) return k
  let end = 0
  for (let i = 0; i < 64 || i < end + 32; i++) {
    const block = new Uint8Array(k.length * 64)
    for (let j = 0; j < 64; j++) block.set(k, j * k.length)
    const e = await aes(k.subarray(0, 16), k.subarray(16, 32), block, 'hash')
    end = e[e.length - 1] ?? 0
    let sum = 0
    for (let j = 0; j < 16; j++) sum += e[j] ?? 0
    k = new Uint8Array(
      await crypto.subtle.digest(['SHA-256', 'SHA-384', 'SHA-512'][sum % 3] ?? bad(), e),
    )
  }
  return k.subarray(0, 32)
}
export async function security(d: Dict, id?: Value): Promise<Security> {
  if (name(d.get('Filter')) !== 'Standard')
    throw unsupportedOperation('Open this protected file in a PDF program.')
  const r = integer(d.get('R')),
    // Some programs write the 32 flags as a positive number.
    permissions = integer(d.get('P'), -2147483648) | 0
  if (r < 2 || r > 6) throw unsupportedOperation('Open this protected file in a PDF program.')
  // Acrobat fills the 48 bytes of newer files up to 127.
  const user = r >= 5 ? bytes(d.get('U')).subarray(0, 48) : bytes(d.get('U'), 32)
  if (r >= 5 && user.length !== 48) bad()
  function filter(field: 'StrF' | 'StmF') {
    if (r < 4) return 'V2'
    const id = name(d.get(field)) ?? (field === 'StrF' ? 'Identity' : 'StdCF')
    if (id === 'Identity') return 'None'
    const method = name(dict(dict(d.get('CF')).get(id)).get('CFM'))
    if (method !== 'None' && method !== 'V2' && method !== 'AESV2' && method !== 'AESV3')
      throw unsupportedOperation('Unsupported PDF encryption method.')
    return method
  }
  const streamMethod = filter('StmF')
  if ((r >= 5 || streamMethod === 'AESV2') && !globalThis.crypto?.subtle)
    throw unsupportedOperation('Use a secure context with Web Crypto for AES PDF files.')
  // Only attached files can be protected here, so the pages need no password.
  if (streamMethod === 'None' && filter('StrF') === 'None')
    return { permissions, decrypt: async (_, data) => data }
  let key: Uint8Array
  if (r >= 5) {
    check(await modernHash(user.subarray(32, 40), r), user)
    const zero = new Uint8Array(16)
    key = await aes(await modernHash(user.subarray(40), r), zero, bytes(d.get('UE'), 32), 'raw')
    const flags = await aes(key, zero, bytes(d.get('Perms'), 16), 'raw')
    if (
      new DataView(flags.buffer).getInt32(0, true) !== permissions ||
      flags[9] !== 97 ||
      flags[10] !== 100 ||
      flags[11] !== 98
    )
      bad()
  } else {
    const n = r === 2 ? 5 : integer(d.get('Length') ?? (r === 4 ? 128 : 40)) / 8
    if (n < 5 || n > 16 || !Number.isInteger(n)) bad()
    const pad = hex(
      new TextEncoder().encode('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a'),
    )
    const flags = new Uint8Array(4)
    new DataView(flags.buffer).setInt32(0, permissions, true)
    // Broken files can leave out the ID. Then it adds nothing to the key.
    const fileId = bytes(id ?? new Uint8Array())
    const extra =
      r === 4 && d.get('EncryptMetadata') === false ? new Uint8Array(4).fill(255) : new Uint8Array()
    key = md5(join(pad, bytes(d.get('O'), 32), flags, fileId, extra)).subarray(0, n)
    if (r >= 3) for (let i = 0; i < 50; i++) key = md5(key).subarray(0, n)
    let u = rc4(key, r === 2 ? pad : md5(join(pad, fileId)))
    if (r >= 3)
      for (let i = 1; i <= 19; i++)
        u = rc4(
          key.map((x) => x ^ i),
          u,
        )
    check(u, user)
  }
  return {
    permissions,
    async decrypt({ id, gen }, data, isString = false) {
      const method = isString ? filter('StrF') : streamMethod
      if (method === 'AESV2' && !globalThis.crypto?.subtle)
        throw unsupportedOperation('Use a secure context with Web Crypto for AES PDF files.')
      if (method === 'None') return data
      const suffix = Uint8Array.of(id, id >> 8, id >> 16, gen, gen >> 8)
      const salt = method === 'AESV2' ? Uint8Array.of(115, 65, 108, 84) : new Uint8Array()
      const objectKey = r >= 5 ? key : md5(join(key, suffix, salt)).subarray(0, key.length + 5)
      if (method === 'V2') return rc4(objectKey, data)
      return aes(objectKey, data.subarray(0, 16), data.subarray(16), 'stream')
    },
  }
}
