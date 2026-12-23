import { ascii, bad, bound, hex, space } from '../../readers/pdf/syntax.ts'
import { emptyOutline, WorkBudget } from '../../text/outlines.ts'
import { encoding, standard } from './names.ts'
import type { Program } from './program.ts'

// Type 1 section 7. Both streams discard their own prefix.
function decode(bytes: Uint8Array, key: number, skip: number) {
  if (skip === -1) return bytes
  bound(skip >= 0 && skip <= bytes.length)
  const out = new Uint8Array(bytes.length - skip)
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] ?? 0
    if (i >= skip) out[i - skip] = b ^ (key >>> 8)
    key = ((key + b) * 52845 + 22719) & 65535
  }
  return out
}

function unpack(bytes: Uint8Array) {
  if (bytes[0] !== 128) return bytes
  const out = new Uint8Array(bytes.length)
  let n = 0
  for (let p = 0; p < bytes.length && bytes[p + 1] !== 3; ) {
    if (bytes[p] !== 128 || p + 6 > bytes.length) bad()
    const size = new DataView(bytes.buffer, bytes.byteOffset + p + 2, 4).getUint32(0, true)
    p += 6
    if (p + size > bytes.length) bad()
    out.set(bytes.subarray(p, p + size), n)
    n += size
    p += size
  }
  return out.subarray(0, n)
}

export function type1(input: Uint8Array): Program {
  bound(input.length <= 4 << 20)
  const file = unpack(input)
  const header = ascii(file, 0, Math.min(file.length, 65536)).split(/\beexec\b/u)[0] ?? ''
  const matrix = /\/FontMatrix\s*[[{]([^\]}]{1,150})/u
    .exec(header)?.[1]
    ?.trim()
    .split(/\s+/u)
    .map(Number) ?? [0.001, 0, 0, 0.001, 0, 0]
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = matrix
  if (matrix.length !== 6 || !matrix.every(Number.isFinite)) bad()
  // Some subsets redefine the encoding just before eexec.
  const startEncoding = header.lastIndexOf('/Encoding')
  const enc = startEncoding < 0 ? '' : header.slice(startEncoding + 9)
  const codes = encoding(enc.trim().split(/\s/u)[0])?.slice() ?? []
  for (const m of enc.matchAll(/\bdup\s+(\d{1,3})\s*\/([^\s/]+)\s+put/gu))
    if (Number(m[1]) < 256) codes[Number(m[1])] = m[2] ?? ''
  let start = header.length + 5
  // A binary eexec stream may itself start with a whitespace byte.
  if (file[start] === 13 && file[start + 1] === 10) start += 2
  else if (space(file[start] ?? -1)) start++
  if (/^[\s]+[a-f\d]{4}/iu.test(ascii(file, start, start + 40)))
    while (space(file[start] ?? -1)) start++
  const encrypted = file.subarray(start)
  let body = encrypted
  if (/^[a-f\d]{4}$/iu.test(ascii(encrypted, 0, 4))) {
    let p = 0
    while (
      p < body.length &&
      (space(body[p] ?? 0) || /[a-f\d]/iu.test(String.fromCharCode(body[p] ?? 0)))
    )
      p++
    body = hex(body, 0, p)
  }
  const data = decode(body, 55665, 4)
  const names = new Map<string, number>(),
    subrs = new Map<number, Uint8Array>(),
    glyphs: Uint8Array[] = []
  let lenIV = 4,
    chars = false,
    p = 0
  // Scan definitions only. Never evaluate PostScript or scan inside RD data.
  function token() {
    while (p < data.length) {
      const ch = data[p] ?? 0
      if (space(ch)) p++
      else if (ch === 37) {
        while (p < data.length && data[p] !== 10 && data[p] !== 13) p++
      } else break
    }
    const first = p++
    while (p < data.length && !space(data[p] ?? 0) && data[p] !== 47) {
      p++
      bound(p - first <= 4096)
    }
    return String.fromCharCode(...data.subarray(first, p))
  }
  let prev = '',
    size = ''
  while (p < data.length) {
    const t = token()
    if (t === '/lenIV') lenIV = Number(token())
    if (t === '/CharStrings') chars = true
    if (t === 'closefile') break
    if ((t === 'RD' || t === '-|') && /^\d+$/u.test(size)) {
      const n = Number(size)
      if (!Number.isInteger(lenIV) || !space(data[p++] ?? -1) || p + n > data.length) bad()
      const code = decode(data.subarray(p, p + n), 4330, lenIV)
      p += n
      bound(glyphs.length + subrs.size < 16384)
      if (chars) {
        if (!prev.startsWith('/') || prev.length > 256) bad()
        names.set(prev.slice(1), glyphs.length)
        glyphs.push(code)
      } else subrs.set(Number(prev), code)
    }
    prev = size
    size = t
  }
  if (!glyphs.length) bad()
  const budget = new WorkBudget()
  return {
    count: glyphs.length,
    names,
    encoding: codes,
    draw(id) {
      const points: number[] = [],
        tags: number[] = []
      let width = 0,
        work = 0
      function draw(index: number, ox: number, oy: number, component: boolean) {
        let x = ox,
          y = oy,
          side = 0,
          open = false,
          flex = -1
        const stack: number[] = [],
          results: number[] = []
        function close() {
          if (open) tags[tags.length - 1] = (tags.at(-1) ?? 0) | 2
          open = false
        }
        function point(flag: number) {
          const u = a * x + c * y + e,
            v = b * x + d * y + f
          bound(tags.length < 32768 && Math.abs(u) <= 100 && Math.abs(v) <= 100)
          tags.push(flag)
          points.push(u, v)
          open = true
        }
        const arg = (i: number) => stack[i] ?? bad()
        const pop = () => stack.pop() ?? bad()
        function run(code: Uint8Array, depth: number): boolean {
          work += code.length + 1
          bound(depth <= 16 && work <= 262144)
          budget.spend(code.length + 1)
          let at = 0
          const next = () => code[at++] ?? bad()
          while (at < code.length) {
            const op = next()
            bound(stack.length <= 48)
            if (op >= 32) {
              stack.push(
                op <= 246
                  ? op - 139
                  : op <= 250
                    ? (op - 247) * 256 + next() + 108
                    : op < 255
                      ? -(op - 251) * 256 - next() - 108
                      : (next() << 24) | (next() << 16) | (next() << 8) | next(),
              )
              continue
            }
            if (op === 10) {
              if (run(subrs.get(pop()) ?? bad(), depth + 1)) return true
              continue
            }
            if (op === 11) return false
            const cmd = op === 12 ? 1200 + next() : op
            switch (cmd) {
              case 13:
              case 1207:
                side = arg(0)
                x = ox + side
                y = oy + (cmd === 13 ? 0 : arg(1))
                if (!component) width = a * Math.round(arg(cmd === 13 ? 1 : 2))
                break
              case 1:
              case 3:
              case 1200:
              case 1201:
              case 1202:
                break
              case 4:
              case 21:
              case 22:
                x += cmd === 4 ? 0 : arg(0)
                y += cmd === 22 ? 0 : arg(cmd === 4 ? 0 : 1)
                if (flex < 0) {
                  close()
                  point(1)
                }
                break
              case 5:
              case 6:
              case 7:
                if (!open) point(1)
                x += cmd === 7 ? 0 : arg(0)
                y += cmd === 6 ? 0 : arg(cmd === 7 ? 0 : 1)
                point(1)
                break
              case 8:
              case 30:
              case 31: {
                if (!open) point(1)
                let j = 0
                if (cmd !== 30) x += arg(j++)
                if (cmd !== 31) y += arg(j++)
                point(4)
                x += arg(j++)
                y += arg(j++)
                point(4)
                if (cmd !== 31) x += arg(j++)
                if (cmd !== 30) y += arg(j)
                point(1)
                break
              }
              case 9:
                close()
                break
              case 14:
                close()
                return true
              case 1206: {
                if (component) bad()
                const child = (i: number) => names.get(standard[arg(i)] ?? '') ?? bad()
                close()
                draw(child(3), 0, 0, true)
                draw(child(4), side + arg(1) - arg(0), arg(2), true)
                return true
              }
              case 1212: {
                const divisor = pop()
                if (!divisor) bad()
                stack.push(pop() / divisor)
                continue
              }
              case 1216: {
                const other = pop(),
                  n = pop()
                if (n < 0 || n > stack.length || results.length > 48) bad()
                if (other === 1) flex = 0
                else if (other === 2) {
                  // The first move locates the reference point. The next six form two cubics.
                  if (flex < 0 || flex > 6) bad()
                  if (flex > 0) point(flex % 3 ? 4 : 1)
                  flex++
                } else if (other === 0) {
                  if (flex !== 7) bad()
                  results.push(y - oy, x - ox)
                  flex = -1
                } else if (other === 3) results.push(arg(stack.length - 1))
                else bad()
                stack.length -= n
                continue
              }
              case 1217:
                stack.push(results.pop() ?? bad())
                continue
              case 1233:
                x = ox + arg(0)
                y = oy + arg(1)
                break
              default:
                bad()
            }
            stack.length = 0
          }
          return bad()
        }
        if (!run(glyphs[index] ?? bad(), 0)) bad()
      }
      draw(id, 0, 0, false)
      const outline = emptyOutline(tags.length)
      outline.flags.set(tags)
      for (let i = 0; i < tags.length; i++) {
        outline.x[i] = points[i * 2] ?? 0
        outline.y[i] = points[i * 2 + 1] ?? 0
      }
      return { outline, width }
    },
  }
}
