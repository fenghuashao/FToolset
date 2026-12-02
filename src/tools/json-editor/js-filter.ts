import type { JsonValue } from './types';

export type JsFilterResult =
  | { readonly ok: true; readonly value: unknown; readonly formatted: string }
  | { readonly ok: false; readonly error: string };

/* -------------------------------------------------------------------------- */
/* Tokenizer                                                                  */
/* -------------------------------------------------------------------------- */

type TokenType =
  | 'number'
  | 'string'
  | 'template'
  | 'regex'
  | 'ident'
  | 'punct'
  | 'eof';

interface TemplatePart {
  readonly kind: 'text' | 'expr';
  readonly value: string;
}

interface Token {
  readonly type: TokenType;
  readonly value: string;
  readonly pos: number;
  readonly regexFlags?: string;
  readonly templateParts?: TemplatePart[];
}

const MULTI_CHAR_PUNCTS = [
  '===', '!==', '...', '?.(', '?.[', '?.', '=>', '&&', '||', '??', '**', '<=', '>=', '==', '!=',
];

const REGEX_PREV_PUNCTS = new Set([
  '(', '[', '{', ',', ';', ':', '?', '!', '=', '==', '===', '!=', '!==',
  '<', '<=', '>', '>=', '+', '-', '*', '/', '%', '**', '&&', '||', '??', '=>', '...',
]);

const REGEX_PREV_KEYWORDS = new Set(['return', 'typeof', 'in', 'new']);

function readStringLiteral(src: string, start: number): { value: string; next: number } {
  const quote = src[start]!;
  let i = start + 1;
  let out = '';
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === quote) {
      return { value: out, next: i + 1 };
    }
    if (ch === '\\') {
      i += 1;
      if (i >= src.length) throw new Error('Unterminated string literal');
      const esc = src[i]!;
      switch (esc) {
        case 'n': out += '\n'; break;
        case 'r': out += '\r'; break;
        case 't': out += '\t'; break;
        case 'b': out += '\b'; break;
        case 'f': out += '\f'; break;
        case '\\': out += '\\'; break;
        case "'": out += "'"; break;
        case '"': out += '"'; break;
        case '`': out += '`'; break;
        case 'u': {
          const hex = src.slice(i + 1, i + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error('Invalid unicode escape');
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 4;
          break;
        }
        default:
          out += esc;
      }
      i += 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  throw new Error('Unterminated string literal');
}

function readTemplateLiteral(src: string, start: number): { parts: TemplatePart[]; next: number } {
  let i = start + 1;
  let textBuf = '';
  const parts: TemplatePart[] = [];

  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '`') {
      if (textBuf) parts.push({ kind: 'text', value: textBuf });
      return { parts, next: i + 1 };
    }
    if (ch === '\\') {
      i += 1;
      if (i >= src.length) throw new Error('Unterminated template literal');
      const esc = src[i]!;
      switch (esc) {
        case 'n': textBuf += '\n'; break;
        case 'r': textBuf += '\r'; break;
        case 't': textBuf += '\t'; break;
        default: textBuf += esc;
      }
      i += 1;
      continue;
    }
    if (ch === '$' && src[i + 1] === '{') {
      if (textBuf) {
        parts.push({ kind: 'text', value: textBuf });
        textBuf = '';
      }
      i += 2;
      const exprStart = i;
      let depth = 1;
      while (i < src.length && depth > 0) {
        const c = src[i]!;
        if (c === '"' || c === "'") {
          i = readStringLiteral(src, i).next;
          continue;
        }
        if (c === '`') {
          i = readTemplateLiteral(src, i).next;
          continue;
        }
        if (c === '{') depth += 1;
        else if (c === '}') depth -= 1;
        i += 1;
      }
      if (depth !== 0) throw new Error('Unterminated template expression');
      parts.push({ kind: 'expr', value: src.slice(exprStart, i - 1) });
      continue;
    }
    textBuf += ch;
    i += 1;
  }

  throw new Error('Unterminated template literal');
}

function canStartRegex(prev: Token | undefined): boolean {
  if (!prev) return true;
  if (prev.type === 'punct') return REGEX_PREV_PUNCTS.has(prev.value);
  if (prev.type === 'ident') return REGEX_PREV_KEYWORDS.has(prev.value);
  return false;
}

function readRegexLiteral(src: string, start: number): { pattern: string; flags: string; next: number } {
  let i = start + 1;
  let inClass = false;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '[') {
      inClass = true;
    } else if (ch === ']') {
      inClass = false;
    } else if (ch === '/' && !inClass) {
      const pattern = src.slice(start + 1, i);
      i += 1;
      const flagStart = i;
      while (i < src.length && /[a-z]/i.test(src[i]!)) {
        i += 1;
      }
      const flags = src.slice(flagStart, i);
      return { pattern, flags, next: i };
    } else if (ch === '\n' || ch === '\r') {
      throw new Error('Unterminated regular expression');
    }
    i += 1;
  }
  throw new Error('Unterminated regular expression');
}

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Comments
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2);
      i = nl < 0 ? src.length : nl + 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new Error('Unterminated block comment');
      i = end + 2;
      continue;
    }

    // Regex literal
    if (ch === '/' && canStartRegex(tokens[tokens.length - 1])) {
      const { pattern, flags, next } = readRegexLiteral(src, i);
      tokens.push({ type: 'regex', value: pattern, regexFlags: flags, pos: i });
      i = next;
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'") {
      const { value, next } = readStringLiteral(src, i);
      tokens.push({ type: 'string', value, pos: i });
      i = next;
      continue;
    }

    // Template literal
    if (ch === '`') {
      const { parts, next } = readTemplateLiteral(src, i);
      tokens.push({ type: 'template', value: '`', templateParts: parts, pos: i });
      i = next;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const start = i;
      if (ch === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
        i += 2;
        while (i < src.length && /[0-9a-fA-F]/.test(src[i]!)) i += 1;
      } else {
        while (i < src.length && /[0-9]/.test(src[i]!)) i += 1;
        if (src[i] === '.' && /[0-9]/.test(src[i + 1] ?? '')) {
          i += 1;
          while (i < src.length && /[0-9]/.test(src[i]!)) i += 1;
        }
        if (src[i] === 'e' || src[i] === 'E') {
          i += 1;
          if (src[i] === '+' || src[i] === '-') i += 1;
          while (i < src.length && /[0-9]/.test(src[i]!)) i += 1;
        }
      }
      tokens.push({ type: 'number', value: src.slice(start, i), pos: start });
      continue;
    }

    // Identifiers
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < src.length && /[A-Za-z0-9_$]/.test(src[i]!)) i += 1;
      tokens.push({ type: 'ident', value: src.slice(start, i), pos: start });
      continue;
    }

    // Multi-char punctuators
    let matchedMulti = false;
    for (const punct of MULTI_CHAR_PUNCTS) {
      if (src.startsWith(punct, i)) {
        // Distinguish `?.` from ternary `a ? .5 : 1`
        if (punct === '?.' && /[0-9]/.test(src[i + 2] ?? '')) continue;
        // Split `?.(` and `?.[` into `?.` + `(` or `[` via special token value
        if (punct === '?.(' || punct === '?.[') {
          tokens.push({ type: 'punct', value: '?.', pos: i });
          tokens.push({ type: 'punct', value: punct[2]!, pos: i + 2 });
        } else {
          tokens.push({ type: 'punct', value: punct, pos: i });
        }
        i += punct.length;
        matchedMulti = true;
        break;
      }
    }
    if (matchedMulti) continue;

    // Single-char punctuators
    if ('()[]{}.:,;?!+-*/%<>=|&'.includes(ch)) {
      tokens.push({ type: 'punct', value: ch, pos: i });
      i += 1;
      continue;
    }

    throw new Error(`Unexpected character "${ch}" at position ${i + 1}`);
  }

  tokens.push({ type: 'eof', value: '', pos: src.length });
  return tokens;
}

/* -------------------------------------------------------------------------- */
/* AST & Recursive-Descent Parser                                             */
/* -------------------------------------------------------------------------- */

type Pattern =
  | { readonly kind: 'ident'; readonly name: string; readonly defaultExpr?: Expr }
  | { readonly kind: 'rest'; readonly name: string }
  | { readonly kind: 'array'; readonly elements: Array<Pattern | null>; readonly defaultExpr?: Expr }
  | { readonly kind: 'object'; readonly props: Array<{ key: string; target: Pattern }>; readonly defaultExpr?: Expr };

type Stmt =
  | { readonly kind: 'var'; readonly pattern: Pattern; readonly init: Expr }
  | { readonly kind: 'return'; readonly expr?: Expr }
  | { readonly kind: 'expr'; readonly expr: Expr };

type Expr =
  | { readonly kind: 'literal'; readonly value: unknown }
  | { readonly kind: 'regex'; readonly pattern: string; readonly flags: string }
  | { readonly kind: 'template'; readonly parts: Array<{ kind: 'text'; value: string } | { kind: 'expr'; expr: Expr }> }
  | { readonly kind: 'ident'; readonly name: string }
  | { readonly kind: 'array'; readonly items: Array<{ spread: boolean; expr: Expr }> }
  | {
      readonly kind: 'object';
      readonly entries: Array<
        | { readonly spread: true; readonly expr: Expr }
        | { readonly spread: false; readonly key: string | Expr; readonly computed: boolean; readonly value: Expr }
      >;
    }
  | { readonly kind: 'unary'; readonly op: string; readonly arg: Expr }
  | { readonly kind: 'binary'; readonly op: string; readonly left: Expr; readonly right: Expr }
  | { readonly kind: 'conditional'; readonly test: Expr; readonly consequent: Expr; readonly alternate: Expr }
  | { readonly kind: 'member'; readonly object: Expr; readonly property: Expr; readonly computed: boolean; readonly optional: boolean }
  | { readonly kind: 'call'; readonly callee: Expr; readonly args: Array<{ spread: boolean; expr: Expr }>; readonly optional: boolean }
  | { readonly kind: 'new'; readonly callee: Expr; readonly args: Array<{ spread: boolean; expr: Expr }> }
  | { readonly kind: 'arrow'; readonly params: Pattern[]; readonly body: Expr | Stmt[] };

class Parser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  parseExpressionFull(): Expr {
    const expr = this.parseExpression();
    if (this.peek().type !== 'eof') {
      throw new Error(`Unexpected token "${this.peek().value}"`);
    }
    return expr;
  }

  private peek(offset = 0): Token {
    return this.tokens[this.pos + offset] ?? this.tokens[this.tokens.length - 1]!;
  }

  private consume(): Token {
    const tok = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos += 1;
    return tok;
  }

  private matchPunct(val: string): boolean {
    const tok = this.peek();
    if (tok.type === 'punct' && tok.value === val) {
      this.consume();
      return true;
    }
    return false;
  }

  private expectPunct(val: string) {
    if (!this.matchPunct(val)) {
      throw new Error(`Expected "${val}" near "${this.peek().value || 'end of expression'}"`);
    }
  }

  private parseExpression(): Expr {
    return this.parseArrowOrConditional();
  }

  private parseArrowOrConditional(): Expr {
    // Single-identifier arrow: `x => ...`
    if (this.peek().type === 'ident' && this.peek(1).type === 'punct' && this.peek(1).value === '=>') {
      const name = this.consume().value;
      this.consume(); // =>
      const body = this.parseArrowBody();
      return { kind: 'arrow', params: [{ kind: 'ident', name }], body };
    }

    // Parenthesized arrow: `(a, b) => ...` or `() => ...` or `({ a }) => ...`
    if (this.peek().type === 'punct' && this.peek().value === '(') {
      const saved = this.pos;
      const params = this.tryParseArrowParams();
      if (params !== null && this.matchPunct('=>')) {
        const body = this.parseArrowBody();
        return { kind: 'arrow', params, body };
      }
      this.pos = saved;
    }

    return this.parseConditional();
  }

  private tryParseArrowParams(): Pattern[] | null {
    if (!this.matchPunct('(')) return null;
    const params: Pattern[] = [];
    if (this.matchPunct(')')) {
      return this.peek().type === 'punct' && this.peek().value === '=>' ? params : null;
    }
    try {
      while (true) {
        params.push(this.parsePattern());
        if (this.matchPunct(')')) break;
        if (!this.matchPunct(',')) return null;
        if (this.matchPunct(')')) break;
      }
      return this.peek().type === 'punct' && this.peek().value === '=>' ? params : null;
    } catch {
      return null;
    }
  }

  private parsePattern(allowDefault = true): Pattern {
    if (this.matchPunct('...')) {
      const tok = this.consume();
      if (tok.type !== 'ident') throw new Error('Expected identifier after ...');
      return { kind: 'rest', name: tok.value };
    }

    if (this.matchPunct('[')) {
      const elements: Array<Pattern | null> = [];
      while (!this.matchPunct(']')) {
        if (this.matchPunct(',')) {
          elements.push(null);
          continue;
        }
        elements.push(this.parsePattern(true));
        if (this.matchPunct(']')) break;
        this.expectPunct(',');
      }
      const defaultExpr = allowDefault && this.matchPunct('=') ? this.parseExpression() : undefined;
      return { kind: 'array', elements, defaultExpr };
    }

    if (this.matchPunct('{')) {
      const props: Array<{ key: string; target: Pattern }> = [];
      while (!this.matchPunct('}')) {
        const keyTok = this.consume();
        if (keyTok.type !== 'ident' && keyTok.type !== 'string') {
          throw new Error('Expected property name in destructuring pattern');
        }
        const key = keyTok.value;
        let target: Pattern;
        if (this.matchPunct(':')) {
          target = this.parsePattern(true);
        } else {
          const defaultExpr = this.matchPunct('=') ? this.parseExpression() : undefined;
          target = { kind: 'ident', name: key, defaultExpr };
        }
        props.push({ key, target });
        if (this.matchPunct('}')) break;
        this.expectPunct(',');
      }
      const defaultExpr = allowDefault && this.matchPunct('=') ? this.parseExpression() : undefined;
      return { kind: 'object', props, defaultExpr };
    }

    const tok = this.consume();
    if (tok.type !== 'ident') throw new Error(`Expected parameter name, got "${tok.value}"`);
    const defaultExpr = allowDefault && this.matchPunct('=') ? this.parseExpression() : undefined;
    return { kind: 'ident', name: tok.value, defaultExpr };
  }

  private parseArrowBody(): Expr | Stmt[] {
    if (!this.matchPunct('{')) {
      return this.parseExpression();
    }
    const stmts: Stmt[] = [];
    while (!this.matchPunct('}')) {
      if (this.peek().type === 'eof') throw new Error('Unterminated block in arrow function');
      if (this.matchPunct(';')) continue;
      if (this.peek().type === 'ident' && (this.peek().value === 'const' || this.peek().value === 'let')) {
        this.consume();
        const pattern = this.parsePattern(false);
        this.expectPunct('=');
        const init = this.parseExpression();
        this.matchPunct(';');
        stmts.push({ kind: 'var', pattern, init });
      } else if (this.peek().type === 'ident' && this.peek().value === 'return') {
        this.consume();
        if (this.matchPunct(';') || (this.peek().type === 'punct' && this.peek().value === '}')) {
          stmts.push({ kind: 'return' });
        } else {
          const expr = this.parseExpression();
          this.matchPunct(';');
          stmts.push({ kind: 'return', expr });
        }
      } else {
        const expr = this.parseExpression();
        this.matchPunct(';');
        stmts.push({ kind: 'expr', expr });
      }
    }
    return stmts;
  }

  private parseConditional(): Expr {
    const test = this.parseNullish();
    if (this.matchPunct('?')) {
      const consequent = this.parseExpression();
      this.expectPunct(':');
      const alternate = this.parseExpression();
      return { kind: 'conditional', test, consequent, alternate };
    }
    return test;
  }

  private parseNullish(): Expr {
    let left = this.parseLogicalOr();
    while (this.matchPunct('??')) {
      left = { kind: 'binary', op: '??', left, right: this.parseLogicalOr() };
    }
    return left;
  }

  private parseLogicalOr(): Expr {
    let left = this.parseLogicalAnd();
    while (this.matchPunct('||')) {
      left = { kind: 'binary', op: '||', left, right: this.parseLogicalAnd() };
    }
    return left;
  }

  private parseLogicalAnd(): Expr {
    let left = this.parseEquality();
    while (this.matchPunct('&&')) {
      left = { kind: 'binary', op: '&&', left, right: this.parseEquality() };
    }
    return left;
  }

  private parseEquality(): Expr {
    let left = this.parseRelational();
    while (this.peek().type === 'punct' && ['===', '!==', '==', '!='].includes(this.peek().value)) {
      const op = this.consume().value;
      left = { kind: 'binary', op, left, right: this.parseRelational() };
    }
    return left;
  }

  private parseRelational(): Expr {
    let left = this.parseAdditive();
    while (
      (this.peek().type === 'punct' && ['<', '<=', '>', '>='].includes(this.peek().value)) ||
      (this.peek().type === 'ident' && this.peek().value === 'in')
    ) {
      const op = this.consume().value;
      left = { kind: 'binary', op, left, right: this.parseAdditive() };
    }
    return left;
  }

  private parseAdditive(): Expr {
    let left = this.parseMultiplicative();
    while (this.peek().type === 'punct' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.consume().value;
      left = { kind: 'binary', op, left, right: this.parseMultiplicative() };
    }
    return left;
  }

  private parseMultiplicative(): Expr {
    let left = this.parseExponentiation();
    while (this.peek().type === 'punct' && ['*', '/', '%'].includes(this.peek().value)) {
      const op = this.consume().value;
      left = { kind: 'binary', op, left, right: this.parseExponentiation() };
    }
    return left;
  }

  private parseExponentiation(): Expr {
    const left = this.parseUnary();
    if (this.matchPunct('**')) {
      return { kind: 'binary', op: '**', left, right: this.parseExponentiation() };
    }
    return left;
  }

  private parseUnary(): Expr {
    if (this.peek().type === 'punct' && ['!', '-', '+'].includes(this.peek().value)) {
      const op = this.consume().value;
      return { kind: 'unary', op, arg: this.parseUnary() };
    }
    if (this.peek().type === 'ident' && this.peek().value === 'typeof') {
      this.consume();
      return { kind: 'unary', op: 'typeof', arg: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expr {
    let expr = this.parsePrimary();

    while (true) {
      if (this.matchPunct('?.')) {
        if (this.matchPunct('[')) {
          const property = this.parseExpression();
          this.expectPunct(']');
          expr = { kind: 'member', object: expr, property, computed: true, optional: true };
        } else if (this.matchPunct('(')) {
          const args = this.parseArgList();
          expr = { kind: 'call', callee: expr, args, optional: true };
        } else {
          const prop = this.consume();
          if (prop.type !== 'ident') throw new Error('Expected property name after ?.');
          expr = {
            kind: 'member',
            object: expr,
            property: { kind: 'literal', value: prop.value },
            computed: false,
            optional: true,
          };
        }
        continue;
      }

      if (this.matchPunct('.')) {
        const prop = this.consume();
        if (prop.type !== 'ident') throw new Error('Expected property name after "."');
        expr = {
          kind: 'member',
          object: expr,
          property: { kind: 'literal', value: prop.value },
          computed: false,
          optional: false,
        };
        continue;
      }

      if (this.matchPunct('[')) {
        const property = this.parseExpression();
        this.expectPunct(']');
        expr = { kind: 'member', object: expr, property, computed: true, optional: false };
        continue;
      }

      if (this.matchPunct('(')) {
        const args = this.parseArgList();
        expr = { kind: 'call', callee: expr, args, optional: false };
        continue;
      }

      break;
    }

    return expr;
  }

  private parseArgList(): Array<{ spread: boolean; expr: Expr }> {
    const args: Array<{ spread: boolean; expr: Expr }> = [];
    if (this.matchPunct(')')) return args;
    while (true) {
      const spread = this.matchPunct('...');
      args.push({ spread, expr: this.parseExpression() });
      if (this.matchPunct(')')) break;
      this.expectPunct(',');
      if (this.matchPunct(')')) break;
    }
    return args;
  }

  private parsePrimary(): Expr {
    const tok = this.peek();

    if (tok.type === 'number') {
      this.consume();
      return { kind: 'literal', value: Number(tok.value) };
    }

    if (tok.type === 'string') {
      this.consume();
      return { kind: 'literal', value: tok.value };
    }

    if (tok.type === 'regex') {
      this.consume();
      return { kind: 'regex', pattern: tok.value, flags: tok.regexFlags ?? '' };
    }

    if (tok.type === 'template') {
      this.consume();
      const parts = (tok.templateParts ?? []).map((part) => {
        if (part.kind === 'text') return { kind: 'text' as const, value: part.value };
        const subTokens = tokenize(part.value);
        return { kind: 'expr' as const, expr: new Parser(subTokens).parseExpressionFull() };
      });
      return { kind: 'template', parts };
    }

    if (tok.type === 'ident') {
      this.consume();
      if (tok.value === 'true') return { kind: 'literal', value: true };
      if (tok.value === 'false') return { kind: 'literal', value: false };
      if (tok.value === 'null') return { kind: 'literal', value: null };
      if (tok.value === 'undefined') return { kind: 'literal', value: undefined };
      if (tok.value === 'new') {
        const callee = this.parsePrimary();
        const args = this.matchPunct('(') ? this.parseArgList() : [];
        return { kind: 'new', callee, args };
      }
      return { kind: 'ident', name: tok.value };
    }

    if (this.matchPunct('(')) {
      const inner = this.parseExpression();
      this.expectPunct(')');
      return inner;
    }

    if (this.matchPunct('[')) {
      const items: Array<{ spread: boolean; expr: Expr }> = [];
      if (!this.matchPunct(']')) {
        while (true) {
          const spread = this.matchPunct('...');
          items.push({ spread, expr: this.parseExpression() });
          if (this.matchPunct(']')) break;
          this.expectPunct(',');
          if (this.matchPunct(']')) break;
        }
      }
      return { kind: 'array', items };
    }

    if (this.matchPunct('{')) {
      const entries: Array<
        | { readonly spread: true; readonly expr: Expr }
        | { readonly spread: false; readonly key: string | Expr; readonly computed: boolean; readonly value: Expr }
      > = [];
      if (!this.matchPunct('}')) {
        while (true) {
          if (this.matchPunct('...')) {
            entries.push({ spread: true, expr: this.parseExpression() });
          } else if (this.matchPunct('[')) {
            const keyExpr = this.parseExpression();
            this.expectPunct(']');
            this.expectPunct(':');
            const valExpr = this.parseExpression();
            entries.push({ spread: false, key: keyExpr, computed: true, value: valExpr });
          } else {
            const keyTok = this.consume();
            if (keyTok.type !== 'ident' && keyTok.type !== 'string' && keyTok.type !== 'number') {
              throw new Error(`Invalid object key "${keyTok.value}"`);
            }
            if (this.matchPunct(':')) {
              const valExpr = this.parseExpression();
              entries.push({ spread: false, key: keyTok.value, computed: false, value: valExpr });
            } else if (keyTok.type === 'ident') {
              entries.push({
                spread: false,
                key: keyTok.value,
                computed: false,
                value: { kind: 'ident', name: keyTok.value },
              });
            } else {
              throw new Error('Expected ":" after object property key');
            }
          }
          if (this.matchPunct('}')) break;
          this.expectPunct(',');
          if (this.matchPunct('}')) break;
        }
      }
      return { kind: 'object', entries };
    }

    throw new Error(`Unexpected token "${tok.value || 'end of expression'}"`);
  }
}

/* -------------------------------------------------------------------------- */
/* Safe CSP-Compliant Evaluator                                               */
/* -------------------------------------------------------------------------- */

const MAX_STEPS = 50_000;
const MAX_DEPTH = 64;
const BLOCKED_PROPS = new Set(['__proto__', 'prototype', 'constructor']);
const ROOT_ALIASES = new Set(['$', 'data', 'root', 'json', 'this']);

const SAFE_ARRAY_METHODS = new Set([
  'filter', 'map', 'flatMap', 'flat', 'find', 'findIndex', 'findLast', 'findLastIndex',
  'some', 'every', 'reduce', 'reduceRight', 'slice', 'concat', 'includes', 'indexOf',
  'lastIndexOf', 'join', 'at', 'sort', 'toSorted', 'reverse', 'toReversed', 'forEach',
]);

const SAFE_STRING_METHODS = new Set([
  'includes', 'startsWith', 'endsWith', 'indexOf', 'lastIndexOf', 'slice', 'substring',
  'split', 'trim', 'trimStart', 'trimEnd', 'toLowerCase', 'toUpperCase', 'replace',
  'replaceAll', 'match', 'search', 'repeat', 'padStart', 'padEnd', 'charAt', 'at', 'concat',
]);

const SAFE_NUMBER_METHODS = new Set(['toFixed', 'toString', 'toPrecision']);
const SAFE_REGEX_METHODS = new Set(['test', 'exec']);

interface SafeClosure {
  readonly __closure: true;
  readonly call: (args: unknown[]) => unknown;
}

function isSafeClosure(value: unknown): value is SafeClosure {
  return typeof value === 'object' && value !== null && '__closure' in value;
}

const SAFE_GLOBALS: Record<string, unknown> = {
  Object: Object.freeze({
    keys: (obj: unknown) => (obj !== null && typeof obj === 'object' ? Object.keys(obj as object) : []),
    values: (obj: unknown) => (obj !== null && typeof obj === 'object' ? Object.values(obj as object) : []),
    entries: (obj: unknown) => (obj !== null && typeof obj === 'object' ? Object.entries(obj as object) : []),
    fromEntries: (entries: unknown) => {
      if (!Array.isArray(entries)) throw new Error('Object.fromEntries expects an array');
      const out: Record<string, unknown> = {};
      for (const entry of entries) {
        if (!Array.isArray(entry) || entry.length < 2) continue;
        const k = String(entry[0]);
        if (BLOCKED_PROPS.has(k)) throw new Error(`Access to "${k}" is blocked`);
        out[k] = entry[1];
      }
      return out;
    },
    assign: (target: unknown, ...sources: unknown[]) => {
      const out: Record<string, unknown> = target && typeof target === 'object' ? { ...(target as Record<string, unknown>) } : {};
      for (const src of sources) {
        if (!src || typeof src !== 'object') continue;
        for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
          if (BLOCKED_PROPS.has(k)) continue;
          out[k] = v;
        }
      }
      return out;
    },
  }),
  Array: Object.freeze({
    isArray: Array.isArray,
    from: (iterable: unknown) => {
      if (iterable instanceof Set) return Array.from(iterable);
      if (Array.isArray(iterable)) return [...iterable];
      if (typeof iterable === 'string') return Array.from(iterable);
      throw new Error('Array.from expects an array, Set, or string');
    },
  }),
  Math: Object.freeze({
    abs: Math.abs,
    ceil: Math.ceil,
    floor: Math.floor,
    round: Math.round,
    trunc: Math.trunc,
    max: Math.max,
    min: Math.min,
    pow: Math.pow,
    sqrt: Math.sqrt,
    sign: Math.sign,
    PI: Math.PI,
    E: Math.E,
  }),
  JSON: Object.freeze({
    stringify: (val: unknown, _replacer?: unknown, space?: number | string) => JSON.stringify(val, null, space),
    parse: (text: unknown) => JSON.parse(String(text)) as unknown,
  }),
  Number: Object.assign(
    (v: unknown) => Number(v),
    {
      isNaN: Number.isNaN,
      isFinite: Number.isFinite,
      isInteger: Number.isInteger,
      parseInt: Number.parseInt,
      parseFloat: Number.parseFloat,
    },
  ),
  String: (v: unknown) => String(v),
  Boolean: (v: unknown) => Boolean(v),
  parseInt: Number.parseInt,
  parseFloat: Number.parseFloat,
  isNaN: Number.isNaN,
  isFinite: Number.isFinite,
  Set: 'SAFE_SET_CTOR',
  RegExp: 'SAFE_REGEXP_CTOR',
};

type Scope = Map<string, unknown>;

class Evaluator {
  private steps = 0;

  constructor(private readonly root: JsonValue) {}

  evaluate(expr: Expr, scopes: Scope[], depth: number): unknown {
    this.tick();
    if (depth > MAX_DEPTH) throw new Error('Maximum evaluation depth exceeded');

    switch (expr.kind) {
      case 'literal':
        return expr.value;

      case 'regex':
        return new RegExp(expr.pattern, expr.flags);

      case 'template':
        return expr.parts
          .map((part) => (part.kind === 'text' ? part.value : String(this.evaluate(part.expr, scopes, depth + 1))))
          .join('');

      case 'ident':
        return this.resolveIdent(expr.name, scopes);

      case 'array': {
        const out: unknown[] = [];
        for (const item of expr.items) {
          const val = this.evaluate(item.expr, scopes, depth + 1);
          if (item.spread) {
            if (Array.isArray(val)) out.push(...val);
            else if (val instanceof Set) out.push(...Array.from(val));
            else if (typeof val === 'string') out.push(...Array.from(val));
            else throw new Error('Spread target in array is not iterable');
          } else {
            out.push(val);
          }
        }
        return out;
      }

      case 'object': {
        const out: Record<string, unknown> = {};
        for (const entry of expr.entries) {
          if (entry.spread) {
            const val = this.evaluate(entry.expr, scopes, depth + 1);
            if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
              for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
                if (BLOCKED_PROPS.has(k)) continue;
                out[k] = v;
              }
            }
          } else {
            const key = entry.computed
              ? String(this.evaluate(entry.key as Expr, scopes, depth + 1))
              : (entry.key as string);
            if (BLOCKED_PROPS.has(key)) throw new Error(`Property "${key}" is blocked`);
            out[key] = this.evaluate(entry.value, scopes, depth + 1);
          }
        }
        return out;
      }

      case 'unary': {
        const val = this.evaluate(expr.arg, scopes, depth + 1);
        switch (expr.op) {
          case '!': return !val;
          case '-': return -(val as number);
          case '+': return +(val as number);
          case 'typeof': return isSafeClosure(val) ? 'function' : typeof val;
          default: throw new Error(`Unsupported unary operator "${expr.op}"`);
        }
      }

      case 'binary':
        return this.evalBinary(expr.op, expr.left, expr.right, scopes, depth + 1);

      case 'conditional': {
        const cond = this.evaluate(expr.test, scopes, depth + 1);
        return cond
          ? this.evaluate(expr.consequent, scopes, depth + 1)
          : this.evaluate(expr.alternate, scopes, depth + 1);
      }

      case 'member': {
        const obj = this.evaluate(expr.object, scopes, depth + 1);
        if (obj === null || obj === undefined) {
          if (expr.optional) return undefined;
          throw new Error(`Cannot read properties of ${String(obj)}`);
        }
        const key = this.evaluate(expr.property, scopes, depth + 1);
        return this.readProperty(obj, key);
      }

      case 'call':
        return this.evalCall(expr, scopes, depth + 1);

      case 'new': {
        const ctor = this.evaluate(expr.callee, scopes, depth + 1);
        const args = this.evalArgs(expr.args, scopes, depth + 1);
        if (ctor === 'SAFE_SET_CTOR') {
          const first = args[0];
          if (first === undefined) return new Set();
          if (Array.isArray(first) || first instanceof Set || typeof first === 'string') {
            return new Set(first);
          }
          throw new Error('new Set() expects an array, Set, or string');
        }
        if (ctor === 'SAFE_REGEXP_CTOR') {
          return new RegExp(String(args[0] ?? ''), args[1] === undefined ? undefined : String(args[1]));
        }
        throw new Error('Constructor calls are restricted to Set and RegExp');
      }

      case 'arrow': {
        const capturedScopes = scopes.slice();
        const closure: SafeClosure = {
          __closure: true,
          call: (args: unknown[]) => {
            const local: Scope = new Map();
            this.bindParams(expr.params, args, local, capturedScopes, depth + 1);
            const nextScopes = [...capturedScopes, local];
            if (!Array.isArray(expr.body)) {
              return this.evaluate(expr.body, nextScopes, depth + 1);
            }
            for (const stmt of expr.body) {
              this.tick();
              if (stmt.kind === 'var') {
                const initVal = this.evaluate(stmt.init, nextScopes, depth + 1);
                this.bindPattern(stmt.pattern, initVal, local, nextScopes, depth + 1);
              } else if (stmt.kind === 'return') {
                return stmt.expr ? this.evaluate(stmt.expr, nextScopes, depth + 1) : undefined;
              } else {
                this.evaluate(stmt.expr, nextScopes, depth + 1);
              }
            }
            return undefined;
          },
        };
        return closure;
      }
    }
  }

  private tick() {
    this.steps += 1;
    if (this.steps > MAX_STEPS) {
      throw new Error('Expression exceeded maximum execution steps');
    }
  }

  private resolveIdent(name: string, scopes: Scope[]): unknown {
    if (BLOCKED_PROPS.has(name)) {
      throw new Error(`Access to "${name}" is blocked`);
    }
    for (let i = scopes.length - 1; i >= 0; i -= 1) {
      const scope = scopes[i]!;
      if (scope.has(name)) return scope.get(name);
    }
    if (ROOT_ALIASES.has(name)) return this.root;
    if (
      this.root !== null &&
      typeof this.root === 'object' &&
      !Array.isArray(this.root) &&
      Object.prototype.hasOwnProperty.call(this.root, name)
    ) {
      return this.root[name];
    }
    if (Object.prototype.hasOwnProperty.call(SAFE_GLOBALS, name)) {
      return SAFE_GLOBALS[name];
    }
    throw new Error(`Unknown identifier "${name}"`);
  }

  private bindParams(
    params: Pattern[],
    args: unknown[],
    local: Scope,
    scopes: Scope[],
    depth: number,
  ) {
    for (let i = 0; i < params.length; i += 1) {
      const param = params[i]!;
      if (param.kind === 'rest') {
        local.set(param.name, args.slice(i));
        return;
      }
      this.bindPattern(param, args[i], local, scopes, depth);
    }
  }

  private bindPattern(
    pattern: Pattern,
    value: unknown,
    local: Scope,
    scopes: Scope[],
    depth: number,
  ) {
    if (pattern.kind === 'rest') {
      local.set(pattern.name, value);
      return;
    }

    const resolved =
      value === undefined && pattern.defaultExpr
        ? this.evaluate(pattern.defaultExpr, [...scopes, local], depth + 1)
        : value;

    if (pattern.kind === 'ident') {
      local.set(pattern.name, resolved);
      return;
    }

    if (pattern.kind === 'array') {
      const arr = Array.isArray(resolved) ? resolved : [];
      for (let i = 0; i < pattern.elements.length; i += 1) {
        const elem = pattern.elements[i];
        if (!elem) continue;
        if (elem.kind === 'rest') {
          local.set(elem.name, arr.slice(i));
          return;
        }
        this.bindPattern(elem, arr[i], local, scopes, depth + 1);
      }
      return;
    }

    if (pattern.kind === 'object') {
      const obj = resolved !== null && typeof resolved === 'object' ? (resolved as Record<string, unknown>) : {};
      for (const prop of pattern.props) {
        const propVal = !BLOCKED_PROPS.has(prop.key) && Object.prototype.hasOwnProperty.call(obj, prop.key)
          ? obj[prop.key]
          : undefined;
        this.bindPattern(prop.target, propVal, local, scopes, depth + 1);
      }
    }
  }

  private evalBinary(op: string, leftExpr: Expr, rightExpr: Expr, scopes: Scope[], depth: number): unknown {
    if (op === '&&') {
      const left = this.evaluate(leftExpr, scopes, depth);
      return left ? this.evaluate(rightExpr, scopes, depth) : left;
    }
    if (op === '||') {
      const left = this.evaluate(leftExpr, scopes, depth);
      return left ? left : this.evaluate(rightExpr, scopes, depth);
    }
    if (op === '??') {
      const left = this.evaluate(leftExpr, scopes, depth);
      return left !== null && left !== undefined ? left : this.evaluate(rightExpr, scopes, depth);
    }

    const left = this.evaluate(leftExpr, scopes, depth);
    const right = this.evaluate(rightExpr, scopes, depth);

    switch (op) {
      case '===': return left === right;
      case '!==': return left !== right;
      // eslint-disable-next-line eqeqeq
      case '==': return left == right;
      // eslint-disable-next-line eqeqeq
      case '!=': return left != right;
      case '<': return (left as number | string) < (right as number | string);
      case '<=': return (left as number | string) <= (right as number | string);
      case '>': return (left as number | string) > (right as number | string);
      case '>=': return (left as number | string) >= (right as number | string);
      case 'in': {
        if (right === null || typeof right !== 'object') return false;
        const key = String(left);
        if (BLOCKED_PROPS.has(key)) return false;
        return Object.prototype.hasOwnProperty.call(right, key);
      }
      case '+':
        if (typeof left === 'string' || typeof right === 'string') {
          return `${String(left)}${String(right)}`;
        }
        return (left as number) + (right as number);
      case '-': return (left as number) - (right as number);
      case '*': return (left as number) * (right as number);
      case '/': return (left as number) / (right as number);
      case '%': return (left as number) % (right as number);
      case '**': return (left as number) ** (right as number);
      default:
        throw new Error(`Unsupported binary operator "${op}"`);
    }
  }

  private readProperty(obj: unknown, rawKey: unknown): unknown {
    const key = String(rawKey);
    if (BLOCKED_PROPS.has(key)) {
      throw new Error(`Access to "${key}" is blocked`);
    }
    if (Array.isArray(obj)) {
      if (key === 'length') return obj.length;
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        return obj[key as unknown as number];
      }
      return undefined;
    }
    if (typeof obj === 'string') {
      if (key === 'length') return obj.length;
      const idx = Number(key);
      if (Number.isInteger(idx) && idx >= 0 && idx < obj.length) return obj[idx];
      return undefined;
    }
    if (obj instanceof Set) {
      if (key === 'size') return obj.size;
      return undefined;
    }
    if (typeof obj === 'object' && obj !== null) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        return (obj as Record<string, unknown>)[key];
      }
      return undefined;
    }
    return undefined;
  }

  private evalArgs(argSpecs: Array<{ spread: boolean; expr: Expr }>, scopes: Scope[], depth: number): unknown[] {
    const out: unknown[] = [];
    for (const spec of argSpecs) {
      const val = this.evaluate(spec.expr, scopes, depth);
      if (spec.spread) {
        if (Array.isArray(val)) out.push(...val);
        else if (val instanceof Set) out.push(...Array.from(val));
        else throw new Error('Spread argument is not iterable');
      } else {
        out.push(val);
      }
    }
    return out;
  }

  private unwrapCallback(fn: unknown): (...cbArgs: unknown[]) => unknown {
    if (isSafeClosure(fn)) {
      return (...cbArgs: unknown[]) => {
        this.tick();
        return fn.call(cbArgs);
      };
    }
    if (typeof fn === 'function') {
      return (...cbArgs: unknown[]) => {
        this.tick();
        return (fn as (...a: unknown[]) => unknown)(...cbArgs);
      };
    }
    throw new Error('Expected a function callback');
  }

  private evalCall(
    expr: Extract<Expr, { kind: 'call' }>,
    scopes: Scope[],
    depth: number,
  ): unknown {
    // Method call: `target.method(...args)` or `target?.method(...args)`
    if (expr.callee.kind === 'member') {
      const target = this.evaluate(expr.callee.object, scopes, depth);
      if (target === null || target === undefined) {
        if (expr.callee.optional || expr.optional) return undefined;
        throw new Error(`Cannot call method on ${String(target)}`);
      }
      const methodName = String(this.evaluate(expr.callee.property, scopes, depth));
      if (BLOCKED_PROPS.has(methodName)) {
        throw new Error(`Access to "${methodName}" is blocked`);
      }
      const args = this.evalArgs(expr.args, scopes, depth);
      return this.invokeMethod(target, methodName, args, expr.optional);
    }

    const callee = this.evaluate(expr.callee, scopes, depth);
    if ((callee === null || callee === undefined) && expr.optional) return undefined;
    const args = this.evalArgs(expr.args, scopes, depth);

    if (isSafeClosure(callee)) {
      return callee.call(args);
    }
    if (typeof callee === 'function') {
      return (callee as (...a: unknown[]) => unknown)(...args);
    }
    throw new Error('Target is not callable');
  }

  private invokeMethod(target: unknown, method: string, args: unknown[], optional: boolean): unknown {
    if (Array.isArray(target)) {
      if (!SAFE_ARRAY_METHODS.has(method)) {
        if (optional) return undefined;
        throw new Error(`Array method "${method}" is not supported`);
      }
      switch (method) {
        case 'filter': return target.filter(this.unwrapCallback(args[0]));
        case 'map': return target.map(this.unwrapCallback(args[0]));
        case 'flatMap': return target.flatMap(this.unwrapCallback(args[0]));
        case 'find': return target.find(this.unwrapCallback(args[0]));
        case 'findIndex': return target.findIndex(this.unwrapCallback(args[0]));
        case 'findLast': {
          const cb = this.unwrapCallback(args[0]);
          for (let i = target.length - 1; i >= 0; i -= 1) {
            if (cb(target[i], i, target)) return target[i];
          }
          return undefined;
        }
        case 'findLastIndex': {
          const cb = this.unwrapCallback(args[0]);
          for (let i = target.length - 1; i >= 0; i -= 1) {
            if (cb(target[i], i, target)) return i;
          }
          return -1;
        }
        case 'some': return target.some(this.unwrapCallback(args[0]));
        case 'every': return target.every(this.unwrapCallback(args[0]));
        case 'forEach':
          target.forEach(this.unwrapCallback(args[0]));
          return undefined;
        case 'reduce': {
          const cb = this.unwrapCallback(args[0]);
          return args.length >= 2
            ? target.reduce((acc, item, idx) => cb(acc, item, idx, target), args[1])
            : target.reduce((acc, item, idx) => cb(acc, item, idx, target));
        }
        case 'reduceRight': {
          const cb = this.unwrapCallback(args[0]);
          return args.length >= 2
            ? target.reduceRight((acc, item, idx) => cb(acc, item, idx, target), args[1])
            : target.reduceRight((acc, item, idx) => cb(acc, item, idx, target));
        }
        case 'sort':
        case 'toSorted': {
          const clone = target.slice();
          if (args[0] === undefined) return clone.sort();
          const cmp = this.unwrapCallback(args[0]);
          return clone.sort((a, b) => Number(cmp(a, b)));
        }
        case 'reverse':
        case 'toReversed':
          return target.slice().reverse();
        case 'flat':
          return target.flat(args[0] === undefined ? 1 : Number(args[0]));
        case 'slice':
          return target.slice(
            args[0] === undefined ? undefined : Number(args[0]),
            args[1] === undefined ? undefined : Number(args[1]),
          );
        case 'concat':
          return target.concat(...args);
        case 'includes':
          return target.includes(args[0], args[1] === undefined ? undefined : Number(args[1]));
        case 'indexOf':
          return target.indexOf(args[0], args[1] === undefined ? undefined : Number(args[1]));
        case 'lastIndexOf':
          return args.length >= 2 ? target.lastIndexOf(args[0], Number(args[1])) : target.lastIndexOf(args[0]);
        case 'join':
          return target.join(args[0] === undefined ? undefined : String(args[0]));
        case 'at':
          return target.at(Number(args[0] ?? 0));
      }
    }

    if (typeof target === 'string') {
      if (!SAFE_STRING_METHODS.has(method)) {
        if (optional) return undefined;
        throw new Error(`String method "${method}" is not supported`);
      }
      const fn = (String.prototype as unknown as Record<string, (...a: unknown[]) => unknown>)[method];
      return fn!.apply(target, args);
    }

    if (typeof target === 'number') {
      if (!SAFE_NUMBER_METHODS.has(method)) {
        if (optional) return undefined;
        throw new Error(`Number method "${method}" is not supported`);
      }
      const fn = (Number.prototype as unknown as Record<string, (...a: unknown[]) => unknown>)[method];
      return fn!.apply(target, args);
    }

    if (target instanceof RegExp) {
      if (!SAFE_REGEX_METHODS.has(method)) {
        if (optional) return undefined;
        throw new Error(`RegExp method "${method}" is not supported`);
      }
      return method === 'test' ? target.test(String(args[0] ?? '')) : target.exec(String(args[0] ?? ''));
    }

    if (target instanceof Set) {
      if (method === 'has') return target.has(args[0]);
      if (optional) return undefined;
      throw new Error(`Set method "${method}" is not supported`);
    }

    // Plain object or safe global namespace (`Object.keys`, `Math.max`, `JSON.stringify`, etc.)
    if (typeof target === 'object' && target !== null && Object.prototype.hasOwnProperty.call(target, method)) {
      const prop = (target as Record<string, unknown>)[method];
      if (isSafeClosure(prop)) return prop.call(args);
      if (typeof prop === 'function') {
        return (prop as (...a: unknown[]) => unknown).apply(target, args);
      }
    }

    if (optional) return undefined;
    throw new Error(`Method "${method}" is not callable`);
  }
}

function normalizeExpression(raw: string, root: JsonValue): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('.') || trimmed.startsWith('?.')) {
    return `$${trimmed}`;
  }
  if (trimmed.startsWith('[')) {
    if (Array.isArray(root) && /^\[\s*\d+\s*\](?:\s*$|[\s.?[(])/.test(trimmed)) {
      return `$${trimmed}`;
    }
    if (
      root !== null &&
      typeof root === 'object' &&
      !Array.isArray(root) &&
      /^\[\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*\](?:\s*$|[\s.?[(])/.test(trimmed)
    ) {
      return `$${trimmed}`;
    }
  }
  return trimmed;
}

function serializeResult(value: unknown, indent = 2): string {
  if (value === undefined) return 'undefined';
  if (value instanceof Set) {
    return JSON.stringify(Array.from(value), null, indent);
  }
  const serialized = JSON.stringify(
    value,
    (_key, val: unknown) => {
      if (val instanceof Set) return Array.from(val);
      if (typeof val === 'number' && !Number.isFinite(val)) return String(val);
      return val;
    },
    indent,
  );
  return serialized ?? String(value);
}

export function evaluateJsFilter(root: JsonValue, expression: string, indent = 2): JsFilterResult {
  const normalized = normalizeExpression(expression, root);
  if (!normalized) {
    return { ok: true, value: root, formatted: JSON.stringify(root, null, indent) };
  }

  try {
    const tokens = tokenize(normalized);
    const ast = new Parser(tokens).parseExpressionFull();
    const evaluator = new Evaluator(root);
    const value = evaluator.evaluate(ast, [], 0);
    return { ok: true, value, formatted: serializeResult(value, indent) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
