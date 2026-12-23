// The base Adobe collections mostly follow the national character sets.
// Keep the two directions separate. Several glyphs can print the same letter.
const cache = new Map<string, { chars: Uint16Array; ids: Uint16Array }>()
function decoder(label: string) {
  try {
    return new TextDecoder(label, { ignoreBOM: true })
  } catch {
    return
  }
}

export function collection(key: string) {
  const saved = cache.get(key)
  if (saved) return saved
  const chars = new Uint16Array(32768)
  const ids = new Uint16Array(65536)
  const bytes = new Uint8Array(2)
  function sequence(first: number, last: number, cp: number) {
    for (let i = first; i <= last; i++) chars[i] = cp++
  }
  function run(label: string, first: number, last: number, code: number, min = 161) {
    const d = decoder(label)
    if (!d) return
    for (let i = first; i <= last && code <= 65535; ) {
      bytes[0] = code >> 8
      bytes[1] = code++
      if ((code & 255) > 254) code = (code & 65280) + 256 + min
      const s = d.decode(bytes)
      const cp = s.charCodeAt(0)
      if (s.length !== 1 || cp === 65533 || (cp >= 0xe000 && cp <= 0xf8ff)) continue
      // KS X 1001 repeats some hanja under different readings.
      if (key === 'Korea1' && cp >= 0xf900 && cp <= 0xfaff) continue
      chars[i++] = cp
    }
  }
  sequence(1, 95, 32)
  if (key === 'Japan1') {
    sequence(231, 324, 32)
    sequence(327, 389, 0xff61)
    run('euc-jp', 633, 769, 0xa1a1)
    run('euc-jp', 770, 1124, 0xa2ea)
    run('euc-jp', 1125, 7477, 0xb0a1)
    sequence(7479, 7554, 0x2500)
    sequence(7555, 7574, 0x2460)
    sequence(7575, 7584, 0x2160)
    chars[1] = chars[231] = 160
    chars[61] = chars[291] = 165
    chars[64] = chars[294] = 818
    chars[65] = chars[295] = 768
    chars[93] = 166
    chars[95] = 732
    chars[97] = 92
    chars[99] = 124
    chars[100] = 126
    chars[244] = 8209
    chars[323] = 65512
    chars[633] = 8195
    chars[665] = 12316
    chars[666] = 8214
    chars.fill(0, 670, 674)
    chars[693] = 8722
    sequence(7887, 7888, 0xfe11)
    chars[7891] = 0x30fc
    const small = 'ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ'
    for (let i = 0; i < small.length; i++) chars[7918 + i] = small.charCodeAt(i)
  } else if (key === 'Korea1') {
    run('euc-kr', 101, 263, 0xa1a1)
    run('euc-kr', 264, 408, 0xa3a1)
    run('euc-kr', 409, 3435, 0xa4d5)
    run('euc-kr', 3436, 8055, 0xcaa1)
    // Some ICU builds decode only KS X 1001. UHC adds the remaining
    // modern Hangul syllables in Unicode order.
    if (chars[3435] === 0xd79d) {
      for (let i = 1086; i <= 3435; i++) ids[chars[i] ?? 0] = i
      let id = 9333
      for (let cp = 0xac00; cp <= 0xd7a3; cp++) if (!ids[cp]) chars[id++] = cp
    }
    sequence(8095, 8186, 33)
    chars[101] = 0x3164
    chars[8154] = chars[96] = 0x20a9
    for (const i of [106, 109, 110, 111, 113, 176, 177, 200, 210, 227]) chars[i] = 0
    chars.copyWithin(8056, 102, 104)
  } else if (key === 'GB1') {
    run('gbk', 96, 189, 0xa1a1)
    run('gbk', 190, 239, 0xa2b1)
    run('gbk', 240, 261, 0xa2e5)
    run('gbk', 262, 573, 0xa3a1)
    run('gbk', 602, 736, 0xa7a1)
    sequence(738, 813, 0x2500)
    chars.copyWithin(814, 262, 356)
    run('gbk', 940, 4694, 0xb0a1)
    run('gbk', 4695, 7702, 0xd8a1)
    chars[573] = 0xfe10
    chars[574] = 0xfe12
    chars[575] = 0xfe11
    chars[7716] = 0x3000
    sequence(29064, 30228, 0xa000)
    sequence(30229, 30283, 0xa490)
  } else if (key === 'CNS1') {
    const big = (first: number, last: number, code: number) => run('big5', first, last, code, 64)
    big(99, 501, 0xa140)
    for (const i of [
      104, 113, 124, 125, 126, 127, 228, 247, 248, 255, 256, 260, 262, 263, 362, 364,
    ])
      chars[i] = 0
    big(595, 5995, 0xa440)
    big(5996, 13645, 0xc940)
    // Big5 assigns a few characters out of radical order.
    function shift(first: number, last: number, by = 1) {
      chars.copyWithin(first, first + by, last + by + 1)
      chars[by === 1 ? last + 1 : first - 1] = 0
    }
    shift(2007, 2430)
    shift(4309, 4695, -1)
    shift(5222, 5410, -1)
    shift(5496, 5641, -1)
    shift(6006, 6038)
    shift(6088, 6133)
    shift(6302, 11072)
    shift(11362, 11477, -1)
    shift(11615, 11718)
    shift(11942, 13645)
    shift(8251, 8888)
    shift(9289, 10925)
    shift(12140, 12782)
    shift(12829, 12899)
    shift(13095, 13584)
    shift(13629, 13645)
    shift(12222, 12307)
    shift(12317, 12639)
    shift(13630, 13640)
    shift(12470, 12525)
    for (const i of [5550, 5551, 8142, 8788]) chars[i] = 0
    sequence(13648, 13741, 32)
    sequence(13761, 13843, 0x3041)
    sequence(13844, 13929, 0x30a1)
  } else {
    sequence(170, 220, 0x3131)
    sequence(221, 222, 0xac00)
    sequence(223, 223, 0xac04)
    sequence(224, 228, 0xac07)
    sequence(11772, 11864, 0xff01)
    sequence(12108, 12150, 0x3164)
    sequence(12400, 12655, 0x1100)
  }
  for (let i = 1; i < chars.length; i++) {
    const cp = chars[i]
    if (cp && !ids[cp]) ids[cp] = i
  }
  const result = { chars, ids }
  cache.set(key, result)
  return result
}

// A predefined CMap gives both the text and a CID for the PDF's widths
// and embedded outlines. Unicode may be known even when the CID is not.
export function predefined(name: string): import('./cmap.ts').CodeMap | undefined {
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
  const sjis = /^(?:(?:90ms|90msp|90pv|83pv|Ext|Add)-)?RKSJ$/u.test(base)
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
      lead <= 128 ||
      (sjis && lead >= 160 && lead <= 223) ||
      (lead >= 253 && /pc|90pv/u.test(base ?? ''))
    return size === (single ? 1 : 2)
  }
  function decode(code: number, size: number) {
    if (!accepts(code, size)) return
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
  const half = base.endsWith('-HW')
  function get(code: number, size: number) {
    const cp = decode(code, size)?.codePointAt(0)
    if (!cp) return
    if (cp >= 32 && cp <= 126) {
      if (jis) {
        if (half) return cp === 92 ? 8719 : cp + 199
        if (base === '90ms-RKSJ' || base === 'RKSJ' || base === 'EUC')
          return cp === 126 && base === '90ms-RKSJ' ? 631 : cp + 199
        if (form && (cp === 92 || cp === 124 || cp === 126)) return ids[cp]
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
    if (gb && form && cp === 0x3127) return 737
    if (jis) {
      if (!form && sjis && code >= 0x8790 && code <= 0x879f) return
      if (base === '90pv-RKSJ' && code >= 0x8740 && code <= 0x879f) return
      if (cp === 0x2011) return 14
      if (cp === 0xa5 && half) return 291
      if (cp === 0xff5e) return 665
      if (cp === 0x2225) return form ? undefined : 666
      if (cp === 0xff0d) return 693
    }
    if (vertical) {
      const id = ids[cp] ?? 0
      if (jis) {
        if (id >= 674 && id <= 691) return id + 7225
        if (id >= 660 && id <= 662) return id + 7231
        if (id >= 665 && id <= 669) return id + 7229
        if (id === 649 || id === 650) return id + 7240
      }
      if (korean && id >= 118 && id <= 129) return id + 7945
      if (big && id >= 128 && id <= 157 && id % 4 < 2) return id + 2
      if (gb) {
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
      if (cp >= 0x3008 && cp <= 0x3011 && gb) return 584 + cp - 0x3008
    }
    return ids[cp] || undefined
  }
  return { vertical, missing: !!label && !dec, collection: key, accepts, decode, get }
}
