// The base Adobe collections mostly follow the national character sets.
// Keep the two directions separate. Several glyphs can print the same letter.
const cache = new Map<string, Collection>()

interface Collection {
  chars: Uint16Array
  ids: Uint16Array
  /** The host has no TextDecoder, so most characters are unknown. */
  unread: boolean
}

export function decoder(label: string) {
  try {
    return new TextDecoder(label, { ignoreBOM: true })
  } catch {
    return
  }
}

// The Encoding Standard gives gbk the decoder of gb18030. Node.js 22.21 has an older table for gbk.
const encodings = { jp: 'shift_jis', kr: 'euc-kr', sc: 'gb18030', tc: 'big5' } as const
export type Language = keyof typeof encodings

/** Older files write the name of a font in the encoding of its language, one byte per character. */
export function fontName(raw: string, language: Language) {
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0))
  for (const label of ['utf-8', encodings[language]])
    try {
      return new TextDecoder(label, { fatal: true }).decode(bytes).normalize('NFKC')
    } catch {
      // Another encoding, or one that this runtime does not know.
    }
  return raw
}

export function collection(key: string): Collection {
  const saved = cache.get(key)
  if (saved) return saved
  const chars = new Uint16Array(32768)
  const ids = new Uint16Array(65536)
  const bytes = new Uint8Array(2)
  let unread = false
  function sequence(first: number, last: number, cp: number) {
    for (let i = first; i <= last; i++) chars[i] = cp++
  }
  function run(label: string, first: number, last: number, code: number, min = 161) {
    const d = decoder(label)
    if (!d) {
      unread ||= typeof TextDecoder !== 'function'
      return
    }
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
  // The vertical brackets come in pairs in Unicode's CJK Compatibility Forms.
  function brackets(start: number) {
    sequence(start, start + 1, 0xfe3f)
    sequence(start + 2, start + 3, 0xfe3d)
    sequence(start + 4, start + 7, 0xfe41)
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
    run('shift_jis', 7601, 7607, 0x876f)
    chars[7891] = 0x30fc
    sequence(7892, 7893, 0xfe31)
    chars[7894] = 0x301c
    brackets(7907)
    sequence(7899, 7900, 0xfe35)
    sequence(7901, 7902, 0xfe39)
    sequence(7903, 7904, 0xfe47)
    sequence(7905, 7906, 0xfe37)
    sequence(7915, 7916, 0xfe3b)
    chars[7917] = 0xff1d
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
    chars.copyWithin(8063, 118, 130)
    chars.copyWithin(8077, 271, 273)
    chars.copyWithin(8081, 289, 295)
    chars[8058] = 0x2025
    chars[8075] = 0x3013
    chars[8076] = 0xff01
    chars[8079] = 0xff0c
    chars[8080] = 0xff0e
    chars[8087] = 0xff3b
    chars[8088] = 0xff3d
    chars[8089] = 0xff3f
    sequence(8090, 8092, 0xff5b)
    chars[8093] = 0xffe3
  } else if (key === 'GB1') {
    run('gb18030', 96, 189, 0xa1a1)
    run('gb18030', 190, 239, 0xa2b1)
    run('gb18030', 240, 261, 0xa2e5)
    run('gb18030', 262, 573, 0xa3a1)
    run('gb18030', 602, 736, 0xa7a1)
    sequence(738, 813, 0x2500)
    chars.copyWithin(814, 262, 356)
    run('gb18030', 940, 4694, 0xb0a1)
    run('gb18030', 4695, 7702, 0xd8a1)
    chars[573] = 0xfe10
    chars[574] = 0xfe12
    chars[575] = 0xfe11
    sequence(580, 581, 0xfe35)
    sequence(582, 583, 0xfe39)
    brackets(584)
    sequence(594, 595, 0xfe3b)
    sequence(596, 597, 0xfe37)
    chars[7716] = 0x3000
    sequence(10050, 10051, 0xfe62) // Small plus and minus signs.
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
  const result = { chars, ids, unread }
  // The host can add the decoder later.
  if (!unread) cache.set(key, result)
  return result
}
