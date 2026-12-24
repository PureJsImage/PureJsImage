import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { ascii, type Budget, bound } from './syntax.ts'

// ISO 32000-1, 7.10.5. Procedures may only be operands of if and ifelse.
// Compile them to forward jumps. No names or procedures enter the stack.
const operators = new Set(
  (
    'abs add atan ceiling cos cvi cvr div exp floor idiv ln log mod mul neg round sin sqrt sub truncate ' +
    'and bitshift eq false ge gt le lt ne not or true xor copy dup exch index pop roll'
  ).split(' '),
)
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
  const code: { op: string; value: number; type: number }[] = []
  let at = 0
  function block(depth: number) {
    bound(depth <= 32)
    if (words[at++] !== '{') invalid()
    while (words[at] !== '}') {
      const op = words[at] ?? invalid()
      if (op === '{') {
        const branch = { op: 'if', value: 0, type: 0 }
        code.push(branch)
        block(depth + 1)
        if (words[at] === '{') {
          const jump = { op: 'jump', value: 0, type: 0 }
          code.push(jump)
          branch.value = code.length
          block(depth + 1)
          if (words[at++] !== 'ifelse') invalid()
          jump.value = code.length
        } else {
          if (words[at++] !== 'if') invalid()
          branch.value = code.length
        }
      } else {
        at++
        if (operators.has(op)) code.push({ op, value: 0, type: 0 })
        else if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/u.test(op)) {
          const value = Number(op)
          if (!Number.isFinite(value)) invalid()
          code.push({ op: 'push', value, type: !op.includes('.') && fits(value) ? int : real })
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
  return (x: Float64Array, out: Float64Array) => {
    n = x.length
    stack.set(x)
    types.fill(real, 0, n)
    let work = 0
    for (let pc = 0; pc < code.length; ) {
      const { op, value, type } = code[pc++] ?? invalid()
      work++
      switch (op) {
        case 'push':
          push(value, type)
          continue
        case 'true':
        case 'false':
          push(Number(op === 'true'), bool)
          continue
        case 'if':
          if (!pop(bool)) pc = value
          continue
        case 'jump':
          pc = value
          continue
        case 'pop':
          pop()
          continue
        case 'dup':
          index(0)
          continue
        case 'index':
          index(pop(int))
          continue
        case 'copy': {
          const k = pop(int)
          if (k < 0 || k > n) invalid()
          bound(n + k <= stack.length)
          stack.copyWithin(n, n - k, n)
          types.copyWithin(n, n - k, n)
          n += k
          work += k
          continue
        }
        case 'roll':
        case 'exch': {
          const j = op === 'roll' ? pop(int) : 1
          const k = op === 'roll' ? pop(int) : 2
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
          work += k
          continue
        }
      }
      const b = pop(),
        tb = Number(types[n])
      if (op === 'not') {
        if (tb === real) invalid()
        push(tb === bool ? 1 - b : ~b, tb)
        continue
      }
      if (op === 'eq' || op === 'ne') {
        const a = pop()
        const equal = (types[n] === bool) === (tb === bool) && a === b
        push(Number(equal === (op === 'eq')), bool)
        continue
      }
      if (op === 'and' || op === 'or' || op === 'xor') {
        if (tb === real) invalid()
        const a = pop(tb)
        push(op === 'and' ? a & b : op === 'or' ? a | b : a ^ b, tb)
        continue
      }
      if (tb === bool) invalid()
      switch (op) {
        case 'abs':
          push(Math.abs(b), tb)
          continue
        case 'neg':
          push(-b, tb)
          continue
        case 'cvi':
          if (!fits(Math.trunc(b))) invalid()
          push(Math.trunc(b), int)
          continue
        case 'cvr':
          push(b, real)
          continue
        case 'ceiling':
          push(Math.ceil(b), tb)
          continue
        case 'floor':
          push(Math.floor(b), tb)
          continue
        case 'round':
          push(Math.round(b), tb)
          continue
        case 'truncate':
          push(Math.trunc(b), tb)
          continue
        case 'cos':
          push(Math.cos((b * Math.PI) / 180), real)
          continue
        case 'sin':
          push(Math.sin((b * Math.PI) / 180), real)
          continue
        case 'sqrt':
          push(Math.sqrt(b), real)
          continue
        case 'ln':
          push(Math.log(b), real)
          continue
        case 'log':
          push(Math.log10(b), real)
          continue
      }
      const a = pop(),
        ta = types[n]
      if (ta === bool) invalid()
      const t = ta === int && tb === int ? int : real
      switch (op) {
        case 'add':
          push(a + b, t)
          break
        case 'sub':
          push(a - b, t)
          break
        case 'mul':
          push(a * b, t)
          break
        case 'div':
          push(a / b, real)
          break
        case 'exp':
          push(a ** b, real)
          break
        case 'atan': {
          if (!a && !b) invalid()
          const degrees = (Math.atan2(a, b) * 180) / Math.PI
          push(degrees < 0 ? degrees + 360 : degrees, real)
          break
        }
        case 'lt':
          push(Number(a < b), bool)
          break
        case 'le':
          push(Number(a <= b), bool)
          break
        case 'gt':
          push(Number(a > b), bool)
          break
        case 'ge':
          push(Number(a >= b), bool)
          break
        default:
          if (t !== int) invalid()
          if (op === 'bitshift') push(Math.abs(b) >= 32 ? 0 : b < 0 ? (a >>> -b) | 0 : a << b, int)
          else if (op === 'mod') push(a % b, int)
          else if (op === 'idiv' && fits(Math.trunc(a / b))) push(Math.trunc(a / b), int)
          else invalid()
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
