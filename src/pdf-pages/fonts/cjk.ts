import { collection, decoder } from './cid.ts'
import type { CodeMap } from './cmap.ts'

// A predefined CMap gives both the text and a CID for the PDF's widths
// and embedded outlines. Unicode may be known even when the CID is not.
export function predefined(name: string): CodeMap | undefined {
  if (!/[HV]$/u.test(name) || name.length > 48) return
  const vertical = name.endsWith('V')
  const base =
    name.length === 1
      ? ''
      : name.endsWith('-H') || name.endsWith('-V')
        ? name.slice(0, -2)
        : undefined
  if (base === undefined) return
  const uni =
    /^Uni(JIS(?:2004|Pro|X0213(?:2004)?)?|KS|AKR|GB|CNS)-(UCS2|UTF16|UTF8|UTF32)(?:-HW)?$/u.exec(
      base,
    )
  const form = uni?.[2]
  const sjis = /^(?:(?:90ms|90msp|90pv|83pv)-)?RKSJ$/u.test(base)
  const jis = base === '' || base === 'EUC' || sjis || uni?.[1]?.startsWith('JIS')
  const korean = /^KSC(?:pc-EUC|-EUC|ms-UHC(?:-HW)?)?$/u.test(base) || uni?.[1] === 'KS'
  const gb = /^GB(?:pc-EUC|-EUC|Kp?-EUC|K2K)?$/u.test(base) || uni?.[1] === 'GB'
  const big = /^(?:(?:ETenms|ETen|HKscs|ETHK)-B5|B5pc|B5)$/u.test(base) || uni?.[1] === 'CNS'
  const key = jis
    ? 'Japan1'
    : korean
      ? 'Korea1'
      : gb
        ? 'GB1'
        : big
          ? 'CNS1'
          : uni
            ? 'KR'
            : undefined
  if (!key) return
  const four = base === 'GBK2K'
  const raw = !base || base === 'GB' || base === 'KSC'
  const uhc = base.startsWith('KSCms')
  const label = form
    ? form === 'UTF8'
      ? 'utf-8'
      : ''
    : sjis
      ? 'shift_jis'
      : jis
        ? 'euc-jp'
        : gb
          ? four
            ? 'gb18030'
            : 'gbk'
          : big
            ? 'big5'
            : 'euc-kr'
  const dec = label && decoder(label)
  const bytes = new Uint8Array(4)
  const { ids, chars } = collection(key)
  function accepts(code: number, size: number) {
    const lead = code >>> ((size - 1) * 8)
    if (form === 'UTF8') return size === (lead < 192 ? 1 : lead < 224 ? 2 : lead < 240 ? 3 : 4)
    if (form === 'UTF32') return size === 4
    if (form === 'UTF16' && lead >= 216 && lead <= 219) return size === 4
    if (form || raw) return size === 2
    if (four && size > 1) {
      const second = (code >>> ((size - 2) * 8)) & 255
      if (second >= 48 && second <= 57) return size === 4
    }
    const single =
      lead <= (base === 'KSCpc-EUC' ? 132 : 128) ||
      (sjis && lead >= 160 && lead <= 223) ||
      (lead >= 253 && (base === 'B5pc' || base === 'GBpc-EUC' || base === '90pv-RKSJ')) ||
      (lead >= 254 && base === 'KSCpc-EUC')
    return size === (single ? 1 : 2)
  }
  // In these legacy maps byte 5C prints a currency sign. TextDecoder gives a backslash.
  const currency =
    sjis || base === 'EUC' ? '¥' : base === 'KSC-EUC' || base === 'KSCms-UHC-HW' ? '₩' : undefined
  function character(code: number, size: number) {
    if (!accepts(code, size)) return
    if (currency && size === 1 && code === 92) return currency
    if (form === 'UTF32')
      return code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : undefined
    if (form === 'UCS2' || form === 'UTF16') {
      if (size === 2) return code < 0xd800 || code > 0xdfff ? String.fromCharCode(code) : undefined
      const low = code & 65535
      if (low >= 0xdc00 && low <= 0xdfff) return String.fromCharCode(code >>> 16, low)
      return
    }
    if (!dec) return
    if (raw) {
      if (code >> 8 < 33 || code >> 8 > 126 || (code & 255) < 33 || (code & 255) > 126) return
      code += 0x8080
    }
    if (uhc && size === 2) {
      const row = code >> 8,
        col = code & 255
      if (row <= 198 && (row < 161 || col < 161)) {
        const pos =
          col >= 65 && col <= 90
            ? col - 65
            : col >= 97 && col <= 122
              ? col - 71
              : col >= 129 && col <= 254
                ? col - 77
                : -1
        const index = 9333 + Math.min(32, row - 129) * 178 + Math.max(0, row - 161) * 84 + pos
        const cp = chars[index]
        if (cp && pos >= 0 && index <= 18154) return String.fromCharCode(cp)
        return
      }
    }
    for (let i = size - 1; i >= 0; i--) {
      bytes[i] = code
      code >>>= 8
    }
    const s = dec.decode(bytes.subarray(0, size))
    const cp = s.codePointAt(0)
    if (cp && cp !== 65533 && s.length === (cp > 65535 ? 2 : 1)) return s
    return
  }
  // The same code supplies both the CID and the word. Resolve it once.
  let last = -1
  let text: string | undefined
  function decode(code: number, size: number) {
    const index = size * 2 ** 32 + code
    if (index !== last) {
      text = character(code, size)
      last = index
    }
    return text
  }
  const half = base.endsWith('-HW')
  function get(code: number, size: number) {
    const cp = currency && size === 1 && code === 92 ? code : decode(code, size)?.codePointAt(0)
    if (!cp) return
    if (cp >= 32 && cp <= 126) {
      if (jis) {
        if (half) return cp === 92 ? 8719 : cp + 199
        if (base === '90ms-RKSJ' || base === 'RKSJ' || base === 'EUC')
          return cp === 126 && base === '90ms-RKSJ' ? 631 : cp + 199
        if (form && (cp === 92 || (form !== 'UCS2' && (cp === 124 || cp === 126)))) return ids[cp]
      }
      if (base === 'GB-EUC' || base === 'GBK-EUC') return cp === 32 ? 7716 : cp + 781
      if (base === 'KSC-EUC' || (korean && half)) return cp + 8062
      if (base === 'ETen-B5' || base === 'B5') return cp + 13616
      return cp - 31
    }
    if (cp === 0x3000) return jis ? 633 : korean ? 101 : gb ? 96 : big ? 99 : 12105
    if (big && !form) {
      if (code === 0xa2cc || code === 0xa2ce) return code - 0xa2cc + 362
      if (code >= 0xf9dd) return
    }
    if (big && form && cp >= 0x2550 && cp <= 0x256a) return
    if (gb && form && form !== 'UCS2' && cp === 0x3127) return 737
    if (base === 'KSCpc-EUC' && (code === 0xa1a2 || code === 0xa1a3)) return
    // The 2004 revision and JIS X 0213 can use different glyphs for the same text.
    if (jis && uni && uni[1] !== 'JIS') return
    if (jis) {
      if (!form && sjis && code >= 0x8790 && code <= 0x879f) return
      if (base === '90pv-RKSJ' && code >= 0x8740 && code <= 0x879f) return
      if (form === 'UCS2' && cp === 166) return 99
      if (cp === 0x2011) return 14
      if (cp === 0xa5 && half) return 291
      if (cp === 0xff5e) return vertical ? 7894 : 665
      if (cp === 0x2225) return form ? undefined : vertical ? 7895 : 666
      if (cp === 0xff0d) return 693
    }
    if (vertical) {
      const id = ids[cp] ?? 0
      if (jis) {
        if (id === 697) return 7917
        if (id >= 674 && id <= 691) return id + 7225
        if (id >= 660 && id <= 662) return id + 7231
        if (id >= 665 && id <= 669) return id + 7229
        if (id === 649 || id === 650) return id + 7240
      }
      if (korean) {
        const v = chars.subarray(8056, 8094).indexOf(cp)
        if (v >= 0) return 8056 + v
      }
      if (big && id >= 128 && id <= 157 && id % 4 < 2) return id + 2
      if (gb) {
        if (cp === 0x3010 || cp === 0x3011) return 594 + cp - 0x3010
        if (cp === 0xff5b || cp === 0xff5d) return cp === 0xff5b ? 596 : 597
        if (cp === 0xff01 || cp === 0xff1f) return cp === 0xff01 ? 578 : 579
        if (cp === 0xff0e) return 7707
        if (cp === 0xff1d) return 7708
        if (cp === 0xff3b || cp === 0xff3d) return cp === 0xff3b ? 7709 : 7710
        if (cp === 0xff3f) return 600
        if (cp === 0x2014) return 598
        if (cp === 0x2026) return 599
        if (cp === 0xff0c) return 573
        if (cp === 0xff08 || cp === 0xff09) return 580 + cp - 0xff08
        if (cp === 0x3014 || cp === 0x3015) return 582 + cp - 0x3014
      }
      if (cp === 0x3001 || cp === 0x3002)
        return jis
          ? 7887 + cp - 0x3001
          : korean
            ? 8056 + cp - 0x3001
            : gb
              ? 575 - (cp - 0x3001)
              : ids[cp]
      if (jis) {
        const small = chars.subarray(7918, 7940).indexOf(cp)
        if (small >= 0) return 7918 + small
      }
      if (cp >= 0x3008 && cp <= 0x300f && gb) return 584 + cp - 0x3008
    }
    // Do not select a horizontal glyph for an unsupported vertical variant.
    if (vertical && /^[\p{P}\p{S}]$/u.test(String.fromCodePoint(cp))) return
    if (
      vertical &&
      four &&
      /[ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ]/u.test(String.fromCodePoint(cp))
    )
      return
    return ids[cp] || undefined
  }
  return { vertical, missing: !!label && !dec, collection: key, accepts, decode, get }
}
