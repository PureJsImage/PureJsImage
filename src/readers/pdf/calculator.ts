import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { ascii, type Budget, bound } from './syntax.ts'

// ISO 32000-1, 7.10.5. Procedures may only be operands of if and ifelse.
// Compile them to forward jumps. No names or procedures enter the stack.
// The place in this list is the number of an operator. A gradient can run millions of them, and a
// switch on small numbers finds its case at once. The first three come only from the compiler.
const names = (
  'push if jump true false pop dup index copy roll exch not eq ne and or xor ' +
  'abs neg cvi cvr ceiling floor round truncate cos sin sqrt ln log ' +
  'add sub mul div exp atan lt le gt ge bitshift mod idiv'
).split(' ')
const push = 0,
  branch = 1,
  jump = 2
const real = 0,
  int = 1,
  bool = 2
const fits = (x: number) => (x | 0) === x
function invalid(): never {
  throw invalidInput('Invalid PDF Type 4 tint calculation. Export the picture again.')
}
function compile(bytes: Uint8Array) {
  const words =
    ascii(bytes, 0, bytes.length)
      .replace(/%[^\r\n]*/gu, ' ')
      .replaceAll('\0', ' ')
      .match(/[{}]|[^{}\t\n\f\r ]+/gu) ?? []
  bound(words.length <= 4096)
  const code: { op: number; value: number; type: number }[] = []
  let at = 0
  function block(depth: number) {
    bound(depth <= 32)
    if (words[at++] !== '{') invalid()
    while (words[at] !== '}') {
      const op = words[at] ?? invalid()
      if (op === '{') {
        const test = { op: branch, value: 0, type: 0 }
        code.push(test)
        block(depth + 1)
        if (words[at] === '{') {
          const skip = { op: jump, value: 0, type: 0 }
          code.push(skip)
          test.value = code.length
          block(depth + 1)
          if (words[at++] !== 'ifelse') invalid()
          skip.value = code.length
        } else {
          if (words[at++] !== 'if') invalid()
          test.value = code.length
        }
      } else {
        at++
        const known = names.indexOf(op, jump + 1)
        if (known >= 0) code.push({ op: known, value: 0, type: 0 })
        else if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/u.test(op)) {
          const value = Number(op)
          if (!Number.isFinite(value)) invalid()
          code.push({ op: push, value, type: !op.includes('.') && fits(value) ? int : real })
        } else
          throw unsupportedOperation(
            `Unknown PDF Type 4 tint operator "${op.slice(0, 32)}". Export the picture again.`,
          )
      }
    }
    at++
  }
  block(1)
  if (at !== words.length) invalid()
  return code
}

export function calculator(bytes: Uint8Array, budget: Budget) {
  const code = compile(bytes)
  const count = code.length
  const ops = Uint8Array.from(code, (c) => c.op),
    values = Float64Array.from(code, (c) => c.value),
    kinds = Uint8Array.from(code, (c) => c.type)
  const stack = new Float64Array(128),
    types = new Uint8Array(128)
  const saved = new Float64Array(128),
    tags = new Uint8Array(128)
  let n = 0
  function push(x: number, t: number) {
    bound(n < stack.length)
    if (!Number.isFinite(x)) invalid()
    stack[n] = x
    types[n++] = t === int && !fits(x) ? real : t
  }
  function pop(type?: number) {
    if (!n || (type !== undefined && types[n - 1] !== type)) invalid()
    return Number(stack[--n])
  }
  function index(i: number) {
    if (i < 0 || i >= n) invalid()
    push(Number(stack[n - i - 1]), Number(types[n - i - 1]))
  }
  function roll(j: number, k: number) {
    if (k < 0 || k > n) invalid()
    const shift = ((j % k) + k) % k
    for (let i = 0; i < k; i++) {
      const to = (i + shift) % k
      saved[to] = Number(stack[n - k + i])
      tags[to] = Number(types[n - k + i])
    }
    for (let i = 0; i < k; i++) {
      stack[n - k + i] = Number(saved[i])
      types[n - k + i] = Number(tags[i])
    }
  }
  /** Operators with one number. */
  function single(op: number) {
    const b = pop(),
      t = Number(types[n])
    if (t === bool) invalid()
    switch (op) {
      case 17: // abs
        return push(Math.abs(b), t)
      case 18: // neg
        return push(-b, t)
      case 19: // cvi
        if (!fits(Math.trunc(b))) invalid()
        return push(Math.trunc(b), int)
      case 20: // cvr
        return push(b, real)
      case 21: // ceiling
        return push(Math.ceil(b), t)
      case 22: // floor
        return push(Math.floor(b), t)
      case 23: // round
        return push(Math.round(b), t)
      case 24: // truncate
        return push(Math.trunc(b), t)
      case 25: // cos
        return push(Math.cos((b * Math.PI) / 180), real)
      case 26: // sin
        return push(Math.sin((b * Math.PI) / 180), real)
      case 27: // sqrt
        return push(Math.sqrt(b), real)
      case 28: // ln
        return push(Math.log(b), real)
      default: // log
        return push(Math.log10(b), real)
    }
  }
  /** Operators with two numbers. */
  function pair(op: number) {
    const b = pop(),
      tb = types[n]
    if (tb === bool) invalid()
    const a = pop(),
      ta = types[n]
    if (ta === bool) invalid()
    const t = ta === int && tb === int ? int : real
    switch (op) {
      case 30: // add
        return push(a + b, t)
      case 31: // sub
        return push(a - b, t)
      case 32: // mul
        return push(a * b, t)
      case 33: // div
        return push(a / b, real)
      case 34: // exp
        return push(a ** b, real)
      case 35: {
        // atan
        if (!a && !b) invalid()
        const degrees = (Math.atan2(a, b) * 180) / Math.PI
        return push(degrees < 0 ? degrees + 360 : degrees, real)
      }
      case 36: // lt
        return push(a < b ? 1 : 0, bool)
      case 37: // le
        return push(a <= b ? 1 : 0, bool)
      case 38: // gt
        return push(a > b ? 1 : 0, bool)
      case 39: // ge
        return push(a >= b ? 1 : 0, bool)
    }
    if (t !== int) invalid()
    if (op === 40) return push(Math.abs(b) >= 32 ? 0 : b < 0 ? (a >>> -b) | 0 : a << b, int) // bitshift
    if (op === 41) return push(a % b, int) // mod
    if (!fits(Math.trunc(a / b))) invalid()
    push(Math.trunc(a / b), int) // idiv
  }
  return (x: Float64Array, out: Float64Array) => {
    n = x.length
    stack.set(x)
    types.fill(real, 0, n)
    let work = 0
    for (let pc = 0; pc < count; ) {
      const op = Number(ops[pc]),
        value = Number(values[pc]),
        type = Number(kinds[pc])
      pc++
      work++
      if (op >= 30) {
        pair(op)
        continue
      }
      if (op >= 17) {
        single(op)
        continue
      }
      switch (op) {
        case 0: // push
          push(value, type)
          break
        case 1: // if
          if (!pop(bool)) pc = value
          break
        case 2: // jump
          pc = value
          break
        case 3: // true
          push(1, bool)
          break
        case 4: // false
          push(0, bool)
          break
        case 5: // pop
          pop()
          break
        case 6: // dup
          index(0)
          break
        case 7: // index
          index(pop(int))
          break
        case 8: {
          // copy
          const k = pop(int)
          if (k < 0 || k > n) invalid()
          bound(n + k <= stack.length)
          stack.copyWithin(n, n - k, n)
          types.copyWithin(n, n - k, n)
          n += k
          work += k
          break
        }
        case 9: {
          // roll
          const j = pop(int),
            k = pop(int)
          roll(j, k)
          work += k
          break
        }
        case 10: // exch
          roll(1, 2)
          work += 2
          break
        case 11: {
          // not
          const b = pop(),
            t = Number(types[n])
          if (t === real) invalid()
          push(t === bool ? 1 - b : ~b, t)
          break
        }
        case 12: // eq
        case 13: {
          // ne
          const b = pop(),
            boolean = types[n] === bool
          const a = pop()
          const equal = (types[n] === bool) === boolean && a === b
          push(equal === (op === 12) ? 1 : 0, bool)
          break
        }
        default: {
          // and, or, xor
          const b = pop(),
            t = Number(types[n])
          if (t === real) invalid()
          const a = pop(t)
          push(op === 14 ? a & b : op === 15 ? a | b : a ^ b, t)
        }
      }
    }
    budget.charge(work)
    if (n !== out.length) invalid()
    for (let i = 0; i < n; i++) {
      if (types[i] === bool) invalid()
      out[i] = Number(stack[i])
    }
  }
}
