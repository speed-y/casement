// A small arithmetic evaluator for the launcher. It never uses eval.
// Supports + - * / ^ %, parentheses, "x" as multiply, "18% of 240" and "240 + 10%".

type Tok = { t: 'num'; v: number } | { t: 'op'; v: string }

function tokenize(src: string): Tok[] | null {
  const s = src.toLowerCase().replace(/,/g, '').replace(/×/g, '*').replace(/÷/g, '/').trim()
  const out: Tok[] = []
  let i = 0
  while (i < s.length) {
    const c = s[i]
    if (c === ' ') { i++; continue }
    const num = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i))
    if (num) { out.push({ t: 'num', v: parseFloat(num[1]) }); i += num[1].length; continue }
    if (s.startsWith('of', i)) { out.push({ t: 'op', v: 'of' }); i += 2; continue }
    if (c === 'x') { out.push({ t: 'op', v: '*' }); i++; continue }
    if ('+-*/^()%'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue }
    return null
  }
  return out
}

export function calculate(src: string): number | null {
  const toks = tokenize(src)
  if (!toks || toks.length === 0) return null
  if (!toks.some((t) => t.t === 'op' && t.v !== '(' && t.v !== ')')) return null
  let p = 0
  const peek = () => toks[p]
  const isOp = (v: string) => peek()?.t === 'op' && peek()!.v === v

  // A percentage remembers that it was written as one, so "200 + 10%" adds 10% of 200.
  type Val = { v: number; pct: boolean }

  function primary(): Val {
    const tk = peek()
    if (!tk) throw new Error('end')
    if (tk.t === 'op' && tk.v === '(') {
      p++
      const v = expr()
      if (!isOp(')')) throw new Error('paren')
      p++
      return { v, pct: false }
    }
    if (tk.t === 'op' && tk.v === '-') { p++; const x = postfix(); return { v: -x.v, pct: x.pct } }
    if (tk.t === 'num') { p++; return { v: tk.v, pct: false } }
    throw new Error('unexpected')
  }
  function postfix(): Val {
    const x = primary()
    if (isOp('%')) {
      p++
      if (isOp('of')) { p++; const y = power(); return { v: (x.v / 100) * y.v, pct: false } }
      return { v: x.v / 100, pct: true }
    }
    return x
  }
  function power(): Val {
    const b = postfix()
    if (isOp('^')) { p++; const e = power(); return { v: Math.pow(b.v, e.v), pct: false } }
    return b
  }
  function term(): Val {
    let a = power()
    while (isOp('*') || isOp('/')) {
      const op = peek()!.v
      p++
      const b = power()
      a = { v: op === '*' ? a.v * b.v : a.v / b.v, pct: false }
    }
    return a
  }
  function expr(): number {
    let a = term().v
    while (isOp('+') || isOp('-')) {
      const op = peek()!.v
      p++
      const b = term()
      const amount = b.pct ? a * b.v : b.v
      a = op === '+' ? a + amount : a - amount
    }
    return a
  }
  try {
    const v = expr()
    if (p !== toks.length || !Number.isFinite(v)) return null
    return parseFloat(v.toPrecision(12))
  } catch {
    return null
  }
}

export function formatNumber(n: number): string {
  if (Number.isInteger(n)) return n.toLocaleString('en-US')
  return n.toLocaleString('en-US', { maximumFractionDigits: 10 })
}
