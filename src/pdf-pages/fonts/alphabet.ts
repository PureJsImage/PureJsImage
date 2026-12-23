import { emptyOutline } from '../../text/outlines.ts'
import { roundLetter } from './round.ts'

// Each pair gives x and y on a ten-step cap height. A space lifts the pen.
// Lowercase starts at 3. Descenders go below A.
const letters: Record<string, string> = {
  A: '0A408A 1666',
  B: '0A006081836505 657688796A0A',
  C: '81602002082A6A89',
  D: '0A005082885A0A',
  E: '80000A8A 0575',
  F: '80000A 0575',
  G: '81602002082A6A898545',
  H: '000A 808A 0585',
  I: '0060 303A 0A6A',
  J: '1080886A2A0807',
  K: '000A 8007358A',
  L: '000A8A',
  M: '0A0046808A',
  N: '0A008A80',
  O: '206082886A2A080220',
  P: '0A006081846505',
  Q: '206082886A2A080220 568B',
  R: '0A006081846505 458A',
  S: '8160200103146486886A2A09',
  T: '0080 404A',
  U: '00082A6A8880',
  V: '004A80',
  W: '002A456A80',
  X: '008A 800A',
  Y: '004580 454A',
  Z: '00800A8A',
  a: '042363848A 862607092A6A89',
  b: '000A 05236385886A2A08',
  c: '84632305082A6A89',
  d: '808A 85632305082A6A88',
  e: '068685632305082A6A89',
  f: '7030111A 0363',
  g: '83632305082A6A88 838B6D2D0C',
  h: '000A 052363848A',
  i: '0000 030A',
  j: '4040 434B2D0D',
  k: '000A 8308 368A',
  l: '00091A',
  m: '030A 051333444A 456373848A',
  n: '030A 052363848A',
  o: '236385886A2A080523',
  p: '030D 05236385886A2A08',
  q: '838D 85632305082A6A88',
  r: '030A 062363',
  s: '84631304165687896A2A09',
  t: '20294A6A 0363',
  u: '03082A6A88 838A',
  v: '034A83',
  w: '032A466A83',
  x: '038A 830A',
  y: '034A 832C0D',
  z: '03830A8A',
  '0': '206082886A2A080220 0872',
  '1': '02404A 0A8A',
  '2': '0220608183650A8A',
  '3': '01206081836535 6586896A2A09',
  '4': '6A600787',
  '5': '800005256587896A2A09',
  '6': '80603102082A6A8886652507',
  '7': '00802A',
  '8': '206081836525030120 256586886A2A080625',
  '9': '0A3A68828060200204256584',
  '.': '090A',
  ',': '191A0C',
  ':': '0304 090A',
  ';': '1314 191A0C',
  '!': '0006 090A',
  '?': '0220608183644546 494A',
  "'": '0003',
  '"': '0003 4043',
  '-': '0686',
  _: '0B8B',
  '+': '0585 4149',
  '=': '0383 0787',
  '/': '0A80',
  '\\': '008A',
  '|': '000B',
  '(': '40120307184A',
  ')': '00324347380A',
  '[': '40000A4A',
  ']': '00404A0A',
  '{': '50202405262A5A',
  '}': '00303455363A0A',
  '<': '810589',
  '>': '018509',
  '^': '034083',
  '~': '071536667485',
  '`': '0032',
  '*': '4147 1376 1673',
  '#': '301A 705A 0383 0787',
  '%': '0A80 102123130210 677879695867',
  $: '8261210214447587692908 404B',
  '&': '8A132030515207092A5A84',
  '@': '896A2A0803206082876755532315274755 5357',
  Γ: '0A0080',
  Δ: '0A408A0A',
  Θ: '206082886A2A080220 2565',
  Λ: '0A408A',
  Ξ: '0080 1565 0A8A',
  Π: '0A00808A',
  Σ: '8000450A8A',
  Φ: '404A 226284876828070422',
  Ψ: '000325658380 404A',
  Ω: '0A3A37060320608386676A8A',
  '×': '0289 8209',
  '÷': '0585 4141 4949',
  '±': '0484 4147 0A8A',
  '°': '1030414324030110',
  '•': '253444553625 253545',
  '€': '81603012082A6A89 0464 0767',
  '£': '82603012180A8A 0565',
  '¥': '004580 454A 0585 0787',
  '¢': '84632305082A6A89 515C',
  '…': '090A 494A 898A',
  '≤': '800487 0A8A',
  '≥': '008407 0A8A',
  '≠': '0383 0787 701A',
  '∞': '053446738649563305',
  '√': '05154880',
  π: '0383 232A 63697A',
  µ: '030D 082A6A88 838A',
  Æ: '0A5080 505A8A 1676',
  æ: '0423334449281A090727478784634445 496A89',
  ß: '0A0220608164457586896A4A',
  '©': '206082886A2A080220 64533326274768',
  '®': '206082886A2A080220 2823535525 4568',
  '✓': '062980',
  '✔': '062980 072A81',
  '✕': '0289 8209',
  '✗': '0289 8209',
  '★': '405383667A481A26033340',
  '●': '226284866828060422 335354563633 25454565',
  '†': '404A 0383',
  '‡': '404A 0383 0787',
  '¶': '4A4020032444 7000 707A',
  '§': '816121031646778594623140 0486 087A2A',
  '·': '4545',
  '¹': '103035',
  '²': '0030420444',
  '³': '004022444004',
  '™': '0040 2024 5450729094',
  '‰': '0A601001122310 4858493848 7879898878',
  '¡': '0304 060D',
  '¿': '4344 464726080A2C6C8A',
  '«': '43064A 83468A',
  '»': '03460A 43864A',
  '←': '0787 44074A',
  '→': '0787 44874A',
  '↑': '404A 044084',
  '↓': '404A 064A86',
  '≈': '051334647283 081637677586',
  '∑': '8000450A8A',
  '∏': '1080 202A 707A',
  ð: '106183886A2A0806246486 1270',
  Ð: '1A105082885A1A 0545',
  Þ: '000A 036384866707',
  þ: '000D 036385876909',
  Œ: '80404A8A 402002082A4A 4575',
  œ: '133344483A1A080513 448483637444 486A8A',
  ﬁ: '4040311A 0363 707A 7070',
  ﬂ: '4030111A 0353 70798A',
  ı: '030A',

  '□': '00808A0A00',
  '–': '0686',
  '—': '0686',
}
const aliases = new Map(
  [...'ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ−‘’“”ıØøŁł'].map((c, i) => [c, 'ABEZHIKMNOPTYX-\'\'""ıOoLl'[i] ?? c]),
)
const accents: Record<string, string> = {
  '\u0300': '2062',
  '\u0301': '2260',
  '\u0302': '124072',
  '\u0303': '0230516170',
  '\u0308': '1111 7171',
  '\u030a': '30405142321130',
  '\u0327': '405222',
  '\u030c': '104270',
}
// Coordinates of the feet and caps on the same grid as the stems.
const terminals: Record<string, string> = {
  A: '0A8A',
  B: '000A',
  D: '000A',
  E: '000A',
  F: '000A',
  H: '000A808A',
  K: '000A808A',
  L: '000A',
  M: '000A808A',
  N: '000A80',
  P: '000A',
  R: '000A8A',
  T: '4A',
  U: '0080',
  V: '0080',
  W: '0080',
  X: '000A808A',
  Y: '00804A',
  b: '00',
  d: '808A',
  f: '1A',
  h: '000A8A',
  i: '030A',
  j: '43',
  k: '000A838A',
  l: '001A',
  m: '030A4A8A',
  n: '030A8A',
  p: '030D',
  q: '838D',
  r: '030A',
  u: '03838A',
  v: '0383',
  w: '0383',
  x: '030A838A',
  y: '0383',
}
export function strokes(text: string, width: number, style: string, serif = false) {
  const [ch = '□', mark] = (text === 'fi' ? 'ﬁ' : text === 'fl' ? 'ﬂ' : text).normalize('NFD')
  const letter = ch === 'i' && mark ? 'ı' : (aliases.get(ch) ?? ch)
  if (/^\s$/u.test(ch)) return emptyOutline(0)
  const slant = style.includes('italic') ? 0.2 : 0
  if (!mark && !style.includes('bold') && !style.startsWith('courier') && ch === letter) {
    const round = roundLetter(ch, width, slant, serif ? 0.91 : 1)
    if (round) return round
  }
  if (!letters[letter]) return
  const parts = [...(letters[letter] ?? letters['□'] ?? '').split(' ')]
  const accent = mark ? accents[mark] : undefined
  const body = parts.length
  if (accent) parts.push(...accent.split(' '))
  if (ch === 'Ł' || ch === 'ł') parts.push('0873')
  if (ch === 'Ø' || ch === 'ø') parts.push(ch === 'Ø' ? '0A80' : '0A83')
  let segments = 0,
    right = 0
  for (const part of parts) {
    segments += part.length / 2 - 1
    for (let i = 0; i < part.length; i += 2) right = Math.max(right, Number(part[i]))
  }
  const ends = serif ? (terminals[letter] ?? '') : ''
  const out = emptyOutline(segments * 8 + ends.length * 3)
  const weight = (style.includes('bold') ? 0.074 : 0.049) * (serif ? 0.82 : 1)
  const step = serif ? 0.064 : 0.071
  const scale = Math.min(
    0.105,
    Math.max(0.1, Math.abs(width) - 2 * weight - (serif ? 0.092 : 0.065)) / Math.max(right, 1),
  )
  const left = (Math.abs(width) - right * scale) / 2
  let at = 0
  function point(x: number, y: number, end = false) {
    out.x[at] = left + x + slant * y
    out.y[at] = y
    out.flags[at++] = end ? 3 : 1
  }
  for (const [i, part] of parts.entries()) {
    const offset =
      accent && i >= body ? (mark === '\u0327' ? 10 : letter === letter.toLowerCase() ? -1 : -4) : 0
    let x = 0,
      y = 0
    for (let j = 0; j < part.length; j += 2) {
      const u = Number(part[j]) * scale,
        v = (10 - offset - Number.parseInt(part[j + 1] ?? '', 16)) * step
      if (j) {
        const dx = u - x,
          dy = v - y,
          k = (weight * (serif && !dy && dx ? 0.55 : 1)) / (Math.hypot(dx, dy) || 1)
        const a = dx || dy ? dx * k : weight,
          b = dy * k
        point(x - b, y + a)
        point(u - b, v + a)
        point(u + 0.7 * (a - b), v + 0.7 * (b + a))
        point(u + 0.7 * (a + b), v + 0.7 * (b - a))
        point(u + b, v - a)
        point(x + b, y - a)
        point(x - 0.7 * (a - b), y - 0.7 * (b + a))
        point(x - 0.7 * (a + b), y - 0.7 * (b - a), true)
      }
      x = u
      y = v
    }
  }
  for (let i = 0; i < ends.length; i += 2) {
    const x = Number(ends[i]) * scale,
      row = Number.parseInt(ends[i + 1] ?? '', 16)
    const y = (10 - row) * step
    const tip = Math.min(weight + 0.026, Math.abs(width) * 0.32)
    const sign = row < 5 ? 1 : -1
    point(x - tip * sign, y + 0.6 * weight * sign)
    point(x + tip * sign, y + 0.6 * weight * sign)
    point(x + tip * sign, y - 0.1 * weight * sign)
    point(x + weight * sign, y - weight * sign)
    point(x - weight * sign, y - weight * sign)
    point(x - tip * sign, y - 0.1 * weight * sign, true)
  }
  return out
}
