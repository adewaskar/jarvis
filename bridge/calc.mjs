/**
 * Exact arithmetic. Every number is a fraction of two BigInts, so money never
 * picks up binary rounding; rounding happens once, half up, when printed.
 *
 * A hand-written parser rather than eval: numbers, + - * / ( ), a trailing %
 * and the labels of earlier lines. There is nothing else it can run.
 */

const gcd = (a, b) => {
  while (b) [a, b] = [b, a % b]
  return a < 0n ? -a : a
}

const frac = (n, d = 1n) => {
  if (d === 0n) throw new Error('sıfıra bölme')
  if (d < 0n) [n, d] = [-n, -d]
  const g = gcd(n, d) || 1n
  return { n: n / g, d: d / g }
}

const OPS = {
  '+': (a, b) => frac(a.n * b.d + b.n * a.d, a.d * b.d),
  '-': (a, b) => frac(a.n * b.d - b.n * a.d, a.d * b.d),
  '*': (a, b) => frac(a.n * b.n, a.d * b.d),
  '/': (a, b) => frac(a.n * b.d, a.d * b.n),
}

/** `1234.5` only. A thousands separator is ambiguous, so it is refused. */
function number(text) {
  const [whole, dec = ''] = text.split('.')
  return frac(BigInt(whole + dec), 10n ** BigInt(dec.length))
}

export function evaluate(expression, names = {}) {
  if (expression.length > 1000) throw new Error('ifade çok uzun')
  const tokens = expression.match(/\d+(?:\.\d+)?|[\p{L}_][\p{L}\d_]*|[-+*/()%]|\S/gu) ?? []
  let i = 0
  const primary = () => {
    const t = tokens[i++]
    if (t === '-') return OPS['-'](frac(0n), primary())
    if (t === '+') return primary()
    let v
    if (t === '(') {
      v = sum()
      if (tokens[i++] !== ')') throw new Error('parantez kapanmamış')
    } else if (/^\d/.test(t ?? '')) v = number(t)
    else if (t && Object.hasOwn(names, t)) v = names[t]
    else throw new Error(`anlaşılmayan ifade: ${t ?? 'boş'}`)
    while (tokens[i] === '%') {
      i++
      v = OPS['/'](v, frac(100n))
    }
    return v
  }
  const chain = (next, ops) => () => {
    let v = next()
    while (ops.includes(tokens[i])) v = OPS[tokens[i++]](v, next())
    return v
  }
  const product = chain(primary, ['*', '/'])
  const sum = chain(product, ['+', '-'])
  const v = sum()
  if (i < tokens.length) throw new Error(`anlaşılmayan ifade: ${tokens[i]}`)
  return v
}

/** Rounded half away from zero, in Turkish notation: 1.234.567,89 */
export function format({ n, d }, places = 2) {
  const scale = 10n ** BigInt(places)
  const abs = n < 0n ? -n : n
  const r = (abs * scale * 2n + d) / (d * 2n)
  const digits = r.toString().padStart(places + 1, '0')
  const cut = digits.length - places
  const whole = digits.slice(0, cut).replace(/\B(?=(\d{3})+$)/g, '.')
  return `${n < 0n && r > 0n ? '-' : ''}${whole}${places ? `,${digits.slice(cut)}` : ''}`
}

/** Lines in order; each may use the labels of the ones above it. */
export function calculate(lines, places = 2) {
  const names = Object.create(null)
  return lines.map(({ label, expression, round }) => {
    let v = evaluate(expression, names)
    if (round) {
      const scale = 10n ** BigInt(places)
      const abs = v.n < 0n ? -v.n : v.n
      const r = (abs * scale * 2n + v.d) / (v.d * 2n)
      v = frac(v.n < 0n ? -r : r, scale)
    }
    if (label) names[label] = v
    return { label, value: format(v, places) }
  })
}
