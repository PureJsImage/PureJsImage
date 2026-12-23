// PDF Annex D. Keep character codes, glyph names and Unicode separate.
const byName = new Map<string, string>()
const byChar = new Map<string, string>()
function register(chars: string, names: string) {
  const list = names.split(' ')
  for (const [i, c] of [...chars].entries()) {
    const n = list[i] ?? c
    byName.set(n, c)
    byChar.set(c, n)
  }
}
register(
  ' !"#$%&\'()*+,-./0123456789:;<=>?@',
  'space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at',
)
register(
  '[\\]^_`{|}~',
  'bracketleft backslash bracketright asciicircum underscore grave braceleft bar braceright asciitilde',
)
register(
  '¡¢£¤¥¦§¨©ª«¬®¯°±²³´µ¶·¸¹º»¼½¾¿',
  'exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot registered macron degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown',
)
register(
  'ÆÐ×ØÞßæð÷øþŁłŒœıƒˆˇ˘˙˚˛˜˝',
  'AE Eth multiply Oslash Thorn germandbls ae eth divide oslash thorn Lslash lslash OE oe dotlessi florin circumflex caron breve dotaccent ring ogonek tilde hungarumlaut',
)
register(
  '–—‘’‚“”„†‡•…‰‹›⁄€™−ﬁﬂﬀﬃﬄ',
  'endash emdash quoteleft quoteright quotesinglbase quotedblleft quotedblright quotedblbase dagger daggerdbl bullet ellipsis perthousand guilsinglleft guilsinglright fraction Euro trademark minus fi fl ff ffi ffl',
)
register(
  'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ',
  'Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho Sigma Tau Upsilon Phi Chi Psi Omega',
)
register(
  '∞≤≥≠π∑∏∂∫√≈◊',
  'infinity lessequal greaterequal notequal pi summation product partialdiff integral radical approxequal lozenge',
)
const marks = '\u0300\u0301\u0302\u0303\u0308\u030a\u0327\u030c'
for (const c of 'ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝàáâãäåçèéêëìíîïñòóôõöùúûüýÿŠšŽžŸ') {
  const [base, mark] = c.normalize('NFD')
  register(
    c,
    base +
      String(
        ['grave', 'acute', 'circumflex', 'tilde', 'dieresis', 'ring', 'cedilla', 'caron'][
          marks.indexOf(mark ?? '')
        ],
      ),
  )
}

export function unicode(n: string): string | undefined {
  const key = n.split('.')[0] ?? ''
  if (key.length === 1) return key
  if (/^uni(?:[a-f0-9]{4})+$/iu.test(key)) {
    let result = ''
    for (let p = 3; p < key.length; p += 4)
      result += String.fromCharCode(Number.parseInt(key.slice(p, p + 4), 16))
    return result
  }
  if (/^u[a-f0-9]{4,6}$/iu.test(key)) {
    const cp = Number.parseInt(key.slice(1), 16)
    if (cp <= 0x10ffff) return String.fromCodePoint(cp)
  }
  return byName.get(key) ?? byName.get(key.replace(/(small|oldstyle|superior|inferior)$/u, ''))
}
export function glyphName(c: string) {
  return byChar.get(c) ?? c
}
export const gid = (n: string) => (/^g\d+$/u.test(n) ? Number(n.slice(1)) : undefined)
const ascii = Array.from({ length: 95 }, (_, i) => glyphName(String.fromCharCode(i + 32)))
function vector(start: number, chars: string, base: string[] = []) {
  const out = base.slice()
  for (const [i, c] of [...chars].entries()) if (c !== '_') out[start + i] = glyphName(c)
  return out
}
const basic = Array<string>(32).concat(ascii)
export const standard = vector(
  160,
  "_¡¢£⁄¥ƒ§¤'“«‹›ﬁﬂ_–†‡·_¶•‚„”»…‰_¿_`´ˆ˜¯˘˙¨_˚¸_˝˛ˇ—________________Æ_ª____ŁØŒº_____æ___ı__łøœß",
  basic,
)
standard[39] = 'quoteright'
standard[96] = 'quoteleft'
const win = vector(127, '•€•‚ƒ„…†‡ˆ‰Š‹Œ•Ž••‘’“”•–—˜™š›œ•žŸ ', basic)
for (let i = 161; i <= 255; i++) win[i] = i === 173 ? 'hyphen' : glyphName(String.fromCharCode(i))
export const mac = vector(
  128,
  'ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄¤‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ',
  basic,
)
const expert: string[] = []
function expertRow(start: number, row: string) {
  for (const [i, n] of row.split(' ').entries()) if (n !== '-') expert[start + i] = n
}
expertRow(
  32,
  'space exclamsmall Hungarumlautsmall centoldstyle dollaroldstyle dollarsuperior ampersandsmall Acutesmall parenleftsuperior parenrightsuperior twodotenleader onedotenleader comma hyphen period fraction',
)
for (let i = 0; i < 10; i++) expert[48 + i] = `${win[48 + i]}oldstyle`
expertRow(
  58,
  'colon semicolon - threequartersemdash - questionsmall - - - - Ethsmall - - onequarter onehalf threequarters oneeighth threeeighths fiveeighths seveneighths onethird twothirds',
)
expertRow(
  86,
  'ff fi fl ffi ffl parenleftinferior - parenrightinferior Circumflexsmall hypheninferior Gravesmall',
)
for (let i = 0; i < 26; i++) expert[97 + i] = `${String.fromCharCode(65 + i)}small`
expertRow(123, 'colonmonetary onefitted rupiah Tildesmall')
expertRow(
  129,
  'asuperior centsuperior - - - - Aacutesmall Agravesmall Acircumflexsmall Adieresissmall Atildesmall Aringsmall Ccedillasmall Eacutesmall Egravesmall Ecircumflexsmall Edieresissmall Iacutesmall Igravesmall Icircumflexsmall Idieresissmall Ntildesmall Oacutesmall Ogravesmall Ocircumflexsmall Odieresissmall Otildesmall Uacutesmall Ugravesmall Ucircumflexsmall Udieresissmall',
)
expertRow(
  161,
  'eightsuperior fourinferior threeinferior sixinferior eightinferior seveninferior Scaronsmall - centinferior twoinferior - Dieresissmall - Caronsmall osuperior fiveinferior - commainferior periodinferior Yacutesmall - dollarinferior - - Thornsmall - nineinferior zeroinferior Zcaronsmall AEsmall Oslashsmall questionsmall',
)
expertRow(
  193,
  'oneinferior - - - - - - - Cedillasmall - - - - - OEsmall figuredash hyphensuperior - - - - exclamdownsmall - Ydieresissmall - onesuperior twosuperior threesuperior foursuperior fivesuperior sixsuperior sevensuperior ninesuperior zerosuperior - esuperior rsuperior tsuperior - - isuperior ssuperior dsuperior - - - - - lsuperior Ogoneksmall Brevesmall Macronsmall bsuperior nsuperior msuperior commasuperior periodsuperior Dotaccentsmall Ringsmall',
)
export function encoding(n?: string) {
  switch (n) {
    case 'WinAnsiEncoding':
      return win
    case 'MacRomanEncoding':
      return mac
    case 'MacExpertEncoding':
      return expert
    case 'StandardEncoding':
      return standard
    default:
      return undefined
  }
}

// Standard strings of CFF 1, Appendix A.
export const sids = [
  '.notdef',
  ...standard.filter(Boolean),
  ...Array.from(
    'onesuperior logicalnot mu trademark Eth onehalf plusminus Thorn onequarter divide brokenbar degree thorn threequarters twosuperior registered minus eth multiply threesuperior copyright'.split(
      ' ',
    ),
  ),
  ...[...'ÁÂÄÀÅÃÇÉÊËÈÍÎÏÌÑÓÔÖÒÕŠÚÛÜÙÝŸŽáâäàåãçéêëèíîïìñóôöòõšúûüùýÿž'].map(glyphName),
]
