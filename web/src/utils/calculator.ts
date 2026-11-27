type Token =
  | { type: 'number'; value: number }
  | { type: 'op'; value: '+' | '-' | '*' | '/' }
  | { type: 'paren'; value: '(' | ')' }
  | { type: 'percent' };

/**
 * 为金额输入框提供安全的四则运算求值。
 * 不使用 eval / new Function，只识别数字、括号、+ - * / 与百分号。
 */
export function evaluateAmountExpression(input: string): number {
  const source = input
    .replace(/×/g, '*')
    .replace(/x/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/=+$/g, '')
    .replace(/\s+/g, '')
    .replace(/([\d)%])\(/g, '$1*(');
  if (!source) throw new Error('empty expression');

  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < source.length && /[0-9.]/.test(source[j])) j++;
      const raw = source.slice(i, j);
      if ((raw.match(/\./g) || []).length > 1) throw new Error('invalid number');
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new Error('invalid number');
      tokens.push({ type: 'number', value });
      i = j;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i++;
      continue;
    }
    if (ch === '%') {
      tokens.push({ type: 'percent' });
      i++;
      continue;
    }
    throw new Error(`unexpected character: ${ch}`);
  }

  let pos = 0;

  const applyPercent = (value: number): number => {
    while (tokens[pos]?.type === 'percent') {
      pos++;
      value /= 100;
    }
    return value;
  };

  const parsePrimary = (): number => {
    const token = tokens[pos++];
    if (!token) throw new Error('unexpected end');
    if (token.type === 'number') return applyPercent(token.value);
    if (token.type === 'paren' && token.value === '(') {
      const value = parseExpression();
      const close = tokens[pos];
      if (!close || close.type !== 'paren' || close.value !== ')') throw new Error('missing )');
      pos++;
      return applyPercent(value);
    }
    throw new Error('expected number or (');
  };

  const parseUnary = (): number => {
    const token = tokens[pos];
    if (token?.type === 'op' && (token.value === '+' || token.value === '-')) {
      pos++;
      const value = parseUnary();
      return token.value === '-' ? -value : value;
    }
    return parsePrimary();
  };

  const parseTerm = (): number => {
    let value = parseUnary();
    while (true) {
      const token = tokens[pos];
      if (!token || token.type !== 'op' || (token.value !== '*' && token.value !== '/')) break;
      pos++;
      const rhs = parseUnary();
      if (token.value === '/' && rhs === 0) throw new Error('division by zero');
      value = token.value === '*' ? value * rhs : value / rhs;
    }
    return value;
  };

  function parseExpression(): number {
    let value = parseTerm();
    while (true) {
      const token = tokens[pos];
      if (!token || token.type !== 'op' || (token.value !== '+' && token.value !== '-')) break;
      pos++;
      const rhs = parseTerm();
      value = token.value === '+' ? value + rhs : value - rhs;
    }
    return value;
  }

  const result = parseExpression();
  if (pos !== tokens.length) throw new Error('invalid expression');
  if (!Number.isFinite(result)) throw new Error('result is not finite');
  return result;
}
