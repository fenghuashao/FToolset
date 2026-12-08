import type {
  AutoConvertResult,
  DetectedFormat,
  JsonArray,
  JsonObject,
  JsonParseErrorInfo,
  JsonValue,
  StrictJsonResult,
} from './types';

function offsetToLineColumn(text: string, offset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  let lastLineStart = 0;
  for (let i = 0; i < clamped; i += 1) {
    const ch = text[i];
    if (ch === '\r' && text[i + 1] === '\n') continue;
    if (ch === '\n' || ch === '\r') {
      line += 1;
      lastLineStart = i + 1;
    }
  }
  return { line, column: clamped - lastLineStart + 1 };
}

type JsonStep = 'value' | 'end' | 'object-start' | 'key' | 'colon' | 'object-tail' | 'array-start' | 'array-tail';

// Some JSON.parse errors omit the offset. Walk the grammar only in that case.
function findJsonErrorOffset(input: string): number {
  const pending: JsonStep[] = ['end', 'value'];
  const whitespace = /[ \t\r\n]*/y;
  const number = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
  const stringContent = /(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*/y;
  let offset = 0;

  while (pending.length > 0) {
    const step = pending.pop();
    whitespace.lastIndex = offset;
    whitespace.test(input);
    offset = whitespace.lastIndex;
    const token = input[offset];
    if (token === undefined || step === 'end') return offset;

    switch (step) {
      case 'object-start':
        if (token === '}') offset += 1;
        else pending.push('object-tail', 'value', 'colon', 'key');
        break;
      case 'array-start':
        if (token === ']') offset += 1;
        else pending.push('array-tail', 'value');
        break;
      case 'colon':
        if (token !== ':') return offset;
        offset += 1;
        break;
      case 'object-tail':
      case 'array-tail':
        if (token === ',') {
          if (step === 'object-tail') pending.push(step, 'value', 'colon', 'key');
          else pending.push(step, 'value');
        } else if (token !== (step === 'object-tail' ? '}' : ']')) {
          return offset;
        }
        offset += 1;
        break;
      case 'key':
      case 'value': {
        if (token === '"') {
          stringContent.lastIndex = offset + 1;
          stringContent.test(input);
          offset = stringContent.lastIndex;
          if (input[offset] !== '"') return offset;
          offset += 1;
          break;
        }
        if (step === 'key') return offset;
        if (token === '{' || token === '[') {
          pending.push(token === '{' ? 'object-start' : 'array-start');
          offset += 1;
          break;
        }
        const literal = token === 't' ? 'true' : token === 'f' ? 'false' : token === 'n' ? 'null' : '';
        if (literal) {
          for (const char of literal) {
            if (input[offset] !== char) return offset;
            offset += 1;
          }
        } else {
          number.lastIndex = offset;
          if (!number.test(input)) return offset;
          offset = number.lastIndex;
        }
        break;
      }
    }
  }
  return offset;
}

function extractJsonError(input: string, error: unknown): JsonParseErrorInfo {
  const rawMessage = error instanceof Error ? error.message : String(error);
  // Anchoring avoids mistaking quoted user input for the parser's position.
  const posMatch = /at position (\d+)(?: \(line \d+ column \d+\))?$/.exec(rawMessage);
  const offset = posMatch ? Number(posMatch[1]) : findJsonErrorOffset(input);
  return { message: rawMessage, ...offsetToLineColumn(input, offset) };
}

// Compare decimal values rather than spellings, so 1.00 and 10e-1 both round-trip as 1.
function normalizeDecimal(literal: string): string {
  const sign = literal.startsWith('-') ? '-' : '';
  const [mantissa = '', exponent = '0'] = literal.slice(sign.length).split(/[eE]/, 2);
  const [integer = '', fraction = ''] = mantissa.split('.', 2);
  const digits = (integer + fraction).replace(/^0+/, '');
  if (!digits) return `${sign}0`;

  let end = digits.length;
  while (digits[end - 1] === '0') end -= 1;
  const scale = Number(exponent) - fraction.length + digits.length - end;
  return `${sign}${digits.slice(0, end)}e${scale}`;
}

function canRoundTripNumber(literal: string, value: number): boolean {
  if (!Number.isFinite(value)) return false;
  const serialized = String(value);
  return literal === serialized || normalizeDecimal(literal) === normalizeDecimal(serialized);
}

function findUnsafeJsonNumber(input: string): number | undefined {
  // The input has already passed JSON.parse. Skip string literals so quoted numbers stay untouched.
  const tokens = /"|-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/g;
  let match: RegExpExecArray | null;
  while ((match = tokens.exec(input)) !== null) {
    const token = match[0];
    if (token === '"') {
      let cursor = tokens.lastIndex;
      while (input[cursor] !== '"') cursor += input[cursor] === '\\' ? 2 : 1;
      tokens.lastIndex = cursor + 1;
    } else if (!canRoundTripNumber(token, Number(token))) {
      return match.index;
    }
  }
  return undefined;
}

export function parseJsonStrict(input: string): StrictJsonResult {
  const cleaned = input.replace(/^\uFEFF/, '');
  try {
    const value = JSON.parse(cleaned) as JsonValue;
    const unsafeNumber = findUnsafeJsonNumber(cleaned);
    if (unsafeNumber !== undefined) {
      return {
        ok: false,
        error: {
          code: 'unsafe-number',
          message: 'This number would change if converted. The original text was kept.',
          ...offsetToLineColumn(cleaned, unsafeNumber),
        },
      };
    }
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: extractJsonError(cleaned, error) };
  }
}

type SourceResult<T> = { value: T } | { error: JsonParseErrorInfo } | null;

class SourceSyntaxError extends Error {
  constructor(message: string, readonly offset: number) {
    super(message);
  }
}

function readSource<T>(text: string, parse: () => T | null): SourceResult<T> {
  try {
    const value = parse();
    return value === null ? null : { value };
  } catch (error) {
    if (!(error instanceof SourceSyntaxError)) throw error;
    return { error: { message: error.message, ...offsetToLineColumn(text, error.offset) } };
  }
}

/* -------------------------------------------------------------------------- */
/* URL Params -> JSON                                                         */
/* -------------------------------------------------------------------------- */

const URL_PARAM_KEY_RE = /^[A-Za-z0-9_.\-$%@~]+(?:\[\])?$/;

export function parseUrlParams(input: string): JsonObject | null {
  const result = readUrlParams(input);
  return result && 'value' in result ? result.value : null;
}

function readUrlParams(input: string): SourceResult<JsonObject> {
  const source = input.trimStart();
  const start = input.length - source.length;
  const joins: Array<{ index: number; ampersand: number; removed: number }> = [];
  let removed = 0;
  const trimmed = source.trimEnd().replace(/&[ \t]*(?:\r\n?|\n)[ \t]*|[ \t]*(?:\r\n?|\n)[ \t]*&/g, (match, offset: number) => {
    const length = match.length - 1;
    joins.push({ index: offset - removed, ampersand: offset + match.indexOf('&'), removed: length });
    removed += length;
    return '&';
  });
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('<')) return null;

  const hashIdx = trimmed.indexOf('#');
  const candidate = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const questionIdx = candidate.indexOf('?');
  const relative = questionIdx > 0 && /^\S+$/.test(candidate.slice(0, questionIdx));
  const firstRawKey = /^([^\s=&]+)=/.exec(candidate)?.[1];
  const resemblesQuery = questionIdx === 0 || relative ||
    (firstRawKey !== undefined && URL_PARAM_KEY_RE.test(firstRawKey));

  function invalid(message: string, offset: number): SourceResult<JsonObject> {
    if (!resemblesQuery) return null;
    let original = offset;
    for (const join of joins) {
      if (join.index > offset) break;
      if (join.index === offset) {
        original = join.ampersand;
        break;
      }
      original += join.removed;
    }
    return { error: { message, ...offsetToLineColumn(input, start + original) } };
  }

  const newline = trimmed.search(/[\r\n]/);
  if (newline >= 0) {
    const nextContent = trimmed.slice(newline).search(/\S/);
    return invalid('Expected & between query parameters on separate lines', newline + Math.max(0, nextContent));
  }

  let query = '';
  let queryStart = Math.max(0, questionIdx + 1);
  let explicitUrlOrQuery = false;

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (!parsed.search || parsed.search === '?') return invalid('Expected query parameters after ?', queryStart);
      query = parsed.search.slice(1);
      explicitUrlOrQuery = true;
    } catch {
      return invalid('Invalid URL before the query parameters', trimmed.indexOf('://') + 3);
    }
  } else if (trimmed.startsWith('?')) {
    const rawQuery = candidate.slice(1);
    queryStart += rawQuery.length - rawQuery.trimStart().length;
    query = rawQuery.trim();
    explicitUrlOrQuery = true;
  } else {
    if (questionIdx > 0 && /^[^\s]+\?[^\s]+$/.test(candidate)) {
      query = candidate.slice(questionIdx + 1);
      explicitUrlOrQuery = true;
    } else {
      if (!candidate.includes('=')) return invalid('Expected a name=value query parameter', queryStart);
      // Reject YAML-like key: value lines or prose with unencoded spaces around '='
      if (/:\s/.test(candidate) && !candidate.includes('&')) return null;
      query = candidate;
      queryStart = 0;
    }
  }

  let hasPair = false;
  for (const { 0: segment, index } of query.matchAll(/[^&]+/g)) {
    const offset = queryStart + index;
    const eqIndex = segment.indexOf('=');
    if (eqIndex <= 0) {
      if (!explicitUrlOrQuery) return invalid('Expected a name=value query parameter', offset);
      continue;
    }
    const rawKey = segment.slice(0, eqIndex);
    if (!explicitUrlOrQuery) {
      // Avoid misclassifying plain text like "a = b" or CSS/code snippets as query strings
      const whitespace = segment.search(/\s/);
      if (whitespace >= 0) return invalid('Unexpected whitespace in a query parameter', offset + whitespace);
      let decodedKey: string;
      try {
        decodedKey = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      } catch {
        const invalidEscape = rawKey.search(/%(?![a-f0-9]{2})/i);
        return invalid('Invalid percent encoding in a query parameter name', offset + Math.max(0, invalidEscape));
      }
      if (!URL_PARAM_KEY_RE.test(rawKey) && !URL_PARAM_KEY_RE.test(decodedKey)) {
        return invalid('Invalid query parameter name', offset);
      }
    }
    hasPair = true;
  }

  if (!hasPair) return invalid('Expected a name=value query parameter', queryStart + Math.max(0, query.search(/[^&]/)));

  const params = new URLSearchParams(query);
  const result: JsonObject = {};
  let count = 0;

  for (const [rawKey, value] of params.entries()) {
    const isArrayKey = rawKey.endsWith('[]') && rawKey.length > 2;
    const key = isArrayKey ? rawKey.slice(0, -2) : rawKey;
    if (!key) continue;
    count += 1;

    const existing = result[key];
    if (existing === undefined) {
      result[key] = isArrayKey ? [value] : value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      result[key] = [existing, value];
    }
  }

  return count > 0 ? { value: result } : null;
}

/* -------------------------------------------------------------------------- */
/* XML -> JSON (Pure TypeScript, Node & Browser isomorphic)                   */
/* -------------------------------------------------------------------------- */

const MAX_XML_DEPTH = 128;

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const codePoint = entity.startsWith('#x')
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
        if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return match;
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return match;
        }
      }
    }
  });
}

class XmlParser {
  private pos = 0;
  private readonly len: number;

  constructor(private readonly src: string) {
    this.len = src.length;
  }

  parse(): JsonObject {
    this.skipProlog();
    if (this.src[this.pos] !== '<') this.fail('Expected an XML root element');
    const element = this.parseElement(0);
    this.skipMisc();
    if (this.pos !== this.len) this.fail('Unexpected content after the XML root element');
    return { [element.name]: element.value };
  }

  private fail(message: string, offset = this.pos): never {
    throw new SourceSyntaxError(message, offset);
  }

  private skipWhitespace() {
    while (this.pos < this.len && /\s/.test(this.src[this.pos] ?? '')) {
      this.pos += 1;
    }
  }

  private skipMisc() {
    while (this.pos < this.len) {
      this.skipWhitespace();
      if (this.src.startsWith('<!--', this.pos)) {
        const end = this.src.indexOf('-->', this.pos + 4);
        if (end < 0) this.fail('Unclosed XML comment', this.len);
        this.pos = end + 3;
      } else if (this.src.startsWith('<?', this.pos)) {
        const end = this.src.indexOf('?>', this.pos + 2);
        if (end < 0) this.fail('Unclosed XML processing instruction', this.len);
        this.pos = end + 2;
      } else {
        break;
      }
    }
  }

  private skipProlog() {
    this.skipMisc();
    while (this.src.startsWith('<!DOCTYPE', this.pos) || this.src.startsWith('<!doctype', this.pos)) {
      let depth = 0;
      let i = this.pos;
      while (i < this.len) {
        const ch = this.src[i];
        if (ch === '<') depth += 1;
        else if (ch === '>') {
          depth -= 1;
          if (depth === 0) {
            this.pos = i + 1;
            break;
          }
        }
        i += 1;
      }
      if (depth !== 0) this.fail('Unclosed XML doctype', this.len);
      this.skipMisc();
    }
  }

  private readName(): string | null {
    const start = this.pos;
    if (this.pos >= this.len || !/[A-Za-z_:]/.test(this.src[this.pos] ?? '')) return null;
    this.pos += 1;
    while (this.pos < this.len && /[A-Za-z0-9_.:-]/.test(this.src[this.pos] ?? '')) {
      this.pos += 1;
    }
    return this.src.slice(start, this.pos);
  }

  private parseElement(depth: number): { name: string; value: JsonValue } {
    if (depth > MAX_XML_DEPTH) this.fail('XML nesting too deep');
    if (this.src[this.pos] !== '<') this.fail('Expected an XML opening tag');
    this.pos += 1;

    const name = this.readName();
    if (!name) this.fail('Expected an XML element name');

    const attrs: Record<string, string> = {};
    let hasAttrs = false;

    while (this.pos < this.len) {
      const beforeWs = this.pos;
      this.skipWhitespace();
      if (this.src.startsWith('/>', this.pos)) {
        this.pos += 2;
        if (!hasAttrs) return { name, value: '' };
        return { name, value: attrs };
      }
      if (this.src[this.pos] === '>') {
        this.pos += 1;
        break;
      }
      if (this.pos === beforeWs) this.fail('Expected whitespace or the end of the XML opening tag');

      const attrName = this.readName();
      if (!attrName) this.fail('Expected an XML attribute name');
      this.skipWhitespace();
      if (this.src[this.pos] !== '=') this.fail('Expected = after the XML attribute name');
      this.pos += 1;
      this.skipWhitespace();
      const quote = this.src[this.pos];
      if (quote !== '"' && quote !== "'") this.fail('Expected a quoted XML attribute value');
      this.pos += 1;
      const valStart = this.pos;
      const valEnd = this.src.indexOf(quote, valStart);
      if (valEnd < 0) this.fail('Unclosed XML attribute value', this.len);
      attrs[`@_${attrName}`] = decodeXmlEntities(this.src.slice(valStart, valEnd));
      hasAttrs = true;
      this.pos = valEnd + 1;
    }

    const children: Array<{ name: string; value: JsonValue }> = [];
    const textChunks: string[] = [];

    while (this.pos < this.len) {
      if (this.src.startsWith('</', this.pos)) {
        const closeStart = this.pos;
        this.pos += 2;
        const closeName = this.readName();
        if (!closeName) this.fail('Expected an XML closing tag name');
        if (closeName !== name) this.fail('Expected </' + name + '> but found </' + closeName + '>', closeStart);
        this.skipWhitespace();
        if (this.src[this.pos] !== '>') this.fail('Expected > after the XML closing tag name');
        this.pos += 1;

        const combinedText = textChunks.join('').trim();
        if (children.length === 0) {
          if (!hasAttrs) {
            return { name, value: combinedText };
          }
          const obj: JsonObject = { ...attrs };
          if (combinedText !== '') {
            obj['#text'] = combinedText;
          }
          return { name, value: obj };
        }

        const obj: JsonObject = hasAttrs ? { ...attrs } : {};
        for (const child of children) {
          const existing = obj[child.name];
          if (existing === undefined) {
            obj[child.name] = child.value;
          } else if (Array.isArray(existing)) {
            existing.push(child.value);
          } else {
            obj[child.name] = [existing, child.value];
          }
        }
        if (combinedText !== '') {
          obj['#text'] = combinedText;
        }
        return { name, value: obj };
      }

      if (this.src.startsWith('<![CDATA[', this.pos)) {
        const end = this.src.indexOf(']]>', this.pos + 9);
        if (end < 0) this.fail('Unclosed XML CDATA section', this.len);
        textChunks.push(this.src.slice(this.pos + 9, end));
        this.pos = end + 3;
      } else if (this.src.startsWith('<!--', this.pos)) {
        const end = this.src.indexOf('-->', this.pos + 4);
        if (end < 0) this.fail('Unclosed XML comment', this.len);
        this.pos = end + 3;
      } else if (this.src.startsWith('<?', this.pos)) {
        const end = this.src.indexOf('?>', this.pos + 2);
        if (end < 0) this.fail('Unclosed XML processing instruction', this.len);
        this.pos = end + 2;
      } else if (this.src[this.pos] === '<') {
        children.push(this.parseElement(depth + 1));
      } else {
        const nextTag = this.src.indexOf('<', this.pos);
        if (nextTag < 0) break;
        const rawText = this.src.slice(this.pos, nextTag);
        textChunks.push(decodeXmlEntities(rawText));
        this.pos = nextTag;
      }
    }

    this.fail('Expected </' + name + '> before the end of XML input', this.len);
  }
}

export function parseXml(input: string): JsonObject | null {
  const result = readXml(input);
  return result && 'value' in result ? result.value : null;
}

function readXml(input: string): SourceResult<JsonObject> {
  const cleaned = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!cleaned.trimStart().startsWith('<')) return null;
  return readSource(cleaned, () => new XmlParser(cleaned).parse());
}

/* -------------------------------------------------------------------------- */
/* YAML -> JSON (Pure TypeScript, Node & Browser isomorphic)                  */
/* -------------------------------------------------------------------------- */

interface YamlLine {
  readonly indent: number;
  readonly content: string;
  readonly raw: string;
  readonly hasBreak: boolean;
  readonly offset: number;
}

const MAX_YAML_DEPTH = 100;
const YAML_SEQUENCE_ITEM = /^-(?:[ \t]|$)/;

function stripInlineComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === '"') {
      if (ch === '\\') {
        i += 1;
      } else if (ch === '"') {
        quote = null;
      }
    } else if (quote === "'") {
      if (ch === "'") {
        if (line[i + 1] === "'") {
          i += 1;
        } else {
          quote = null;
        }
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1] ?? ''))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

function unquoteYamlString(raw: string): string | null {
  if (raw.length < 2) return null;
  const quote = raw[0];
  if (quote === '"' && raw[raw.length - 1] === '"') {
    try {
      return JSON.parse(raw) as string;
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (quote === "'" && raw[raw.length - 1] === "'") {
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  return null;
}

function findUnquotedColon(text: string): number {
  let quote: '"' | "'" | null = null;
  let braceDepth = 0;
  let bracketDepth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === '"') {
      if (ch === '\\') i += 1;
      else if (ch === '"') quote = null;
    } else if (quote === "'") {
      if (ch === "'") {
        if (text[i + 1] === "'") i += 1;
        else quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '{') {
      braceDepth += 1;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === '[') {
      bracketDepth += 1;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (ch === ':' && braceDepth === 0 && bracketDepth === 0) {
      const next = text[i + 1];
      if (next === undefined || next === ' ' || next === '\t') {
        return i;
      }
    }
  }
  return -1;
}

function splitYamlFlow(text: string, offset: number): Array<{ text: string; offset: number }> {
  const parts: Array<{ text: string; offset: number }> = [];
  let quote: '"' | "'" | null = null;
  const closing = [text[0] === '[' ? ']' : '}'];
  let start = 1;

  function append(end: number) {
    const raw = text.slice(start, end);
    const item = raw.trimStart();
    const itemOffset = offset + start + raw.length - item.length;
    if (item) parts.push({ text: item.trimEnd(), offset: itemOffset });
  }

  for (let i = 1; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === '"') {
      if (ch === '\\') i += 1;
      else if (ch === '"') quote = null;
    } else if (quote === "'") {
      if (ch === "'") {
        if (text[i + 1] === "'") i += 1;
        else quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '{' || ch === '[') {
      closing.push(ch === '{' ? '}' : ']');
    } else if (ch === '}' || ch === ']') {
      const expected = closing.pop();
      if (ch !== expected) throw new SourceSyntaxError('Expected ' + expected + ' in YAML flow collection', offset + i);
      if (closing.length === 0) {
        append(i);
        const trailing = text.slice(i + 1).search(/\S/);
        if (trailing >= 0) throw new SourceSyntaxError('Unexpected content after YAML flow collection', offset + i + 1 + trailing);
        return parts;
      }
    } else if (ch === ',' && closing.length === 1) {
      if (!text.slice(start, i).trim()) throw new SourceSyntaxError('Expected a YAML flow collection entry', offset + i);
      append(i);
      start = i + 1;
    }
  }
  if (quote) throw new SourceSyntaxError('Unclosed YAML quoted string', offset + text.length);
  throw new SourceSyntaxError('Expected ' + closing.at(-1) + ' before the end of the YAML flow collection', offset + text.length);
}

function checkYamlScalarFeatures(text: string, offset: number): void {
  if (/^[&*!]/.test(text)) {
    throw new SourceSyntaxError('YAML anchors, aliases and tags are not supported', offset);
  }
}

function parseYamlScalar(trimmed: string, depth: number, offset: number): JsonValue {
  if (depth > MAX_YAML_DEPTH) throw new SourceSyntaxError('YAML nesting too deep', offset);
  checkYamlScalarFeatures(trimmed, offset);
  if (trimmed === '' || trimmed === 'null' || trimmed === 'Null' || trimmed === 'NULL' || trimmed === '~') {
    return null;
  }
  if (trimmed === 'true' || trimmed === 'True' || trimmed === 'TRUE') return true;
  if (trimmed === 'false' || trimmed === 'False' || trimmed === 'FALSE') return false;

  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quoted = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')/.exec(trimmed)?.[0];
    if (!quoted) throw new SourceSyntaxError('Unclosed YAML quoted string', offset + trimmed.length);
    const trailing = trimmed.slice(quoted.length).search(/\S/);
    if (trailing >= 0) throw new SourceSyntaxError('Unexpected content after YAML quoted string', offset + quoted.length + trailing);
    return unquoteYamlString(quoted)!;
  }

  if (trimmed.startsWith('[')) {
    return splitYamlFlow(trimmed, offset).map((item) => parseYamlScalar(item.text, depth + 1, item.offset));
  }

  if (trimmed.startsWith('{')) {
    const obj: JsonObject = {};
    for (const entry of splitYamlFlow(trimmed, offset)) {
      const colonIdx = findUnquotedColon(entry.text);
      if (colonIdx < 0) throw new SourceSyntaxError('Expected key: value in YAML flow mapping', entry.offset);
      const rawKey = entry.text.slice(0, colonIdx).trim();
      const rawVal = entry.text.slice(colonIdx + 1).trimStart();
      checkYamlScalarFeatures(rawKey, entry.offset);
      const key = unquoteYamlString(rawKey) ?? rawKey;
      obj[key] = parseYamlScalar(rawVal, depth + 1, entry.offset + entry.text.length - rawVal.length);
    }
    return obj;
  }

  // Numbers (integers without unsafe precision loss, floats, scientific, hex)
  if (/^-?(?:0|[1-9][0-9]*)$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isSafeInteger(num) && canRoundTripNumber(trimmed, num)) return num;
    return trimmed;
  }
  if (/^-?(?:0|[1-9][0-9]*)\.[0-9]+(?:[eE][+-]?[0-9]+)?$/.test(trimmed) || /^-?(?:0|[1-9][0-9]*)[eE][+-]?[0-9]+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (canRoundTripNumber(trimmed, num)) return num;
  }
  if (/^0x[0-9a-fA-F]+$/.test(trimmed)) {
    const num = Number.parseInt(trimmed, 16);
    if (Number.isSafeInteger(num)) return num;
  }

  return trimmed;
}

function foldYamlBlock(lines: readonly string[]): string {
  const parts: string[] = [];
  let previous = -1;
  for (const [index, line] of lines.entries()) {
    if (line === '') continue;
    if (previous < 0) {
      parts.push('\n'.repeat(index));
    } else {
      const distance = index - previous;
      const moreIndented = /^[ \t]/.test(lines[previous]!) || /^[ \t]/.test(line);
      parts.push(moreIndented ? '\n'.repeat(distance) : distance === 1 ? ' ' : '\n'.repeat(distance - 1));
    }
    parts.push(line);
    previous = index;
  }
  return parts.join('');
}

class YamlParser {
  private index = 0;

  constructor(private readonly lines: YamlLine[]) {}

  parse(): JsonValue {
    const firstIndent = this.lines[0]!.indent;
    const value = this.parseNode(firstIndent, 0);
    this.skipBlankLines();
    const next = this.lines[this.index];
    if (next) throw new SourceSyntaxError('Unexpected trailing YAML content', next.offset);
    return value;
  }

  private parseNode(expectedIndent: number, depth: number): JsonValue {
    const line = this.lines[this.index];
    if (!line) return null;
    if (depth > MAX_YAML_DEPTH) throw new SourceSyntaxError('YAML nesting too deep', line.offset);

    if (YAML_SEQUENCE_ITEM.test(line.content)) {
      return this.parseSequence(expectedIndent, depth + 1);
    }
    if (findUnquotedColon(line.content) >= 0) {
      return this.parseMapping(expectedIndent, depth + 1);
    }
    this.index += 1;
    return parseYamlScalar(line.content, depth + 1, line.offset);
  }

  private parseBlockScalar(header: string, parentIndent: number): string {
    const folded = header.startsWith('>');
    const chomp = header.includes('-') ? 'strip' : header.includes('+') ? 'keep' : 'clip';
    const collected: YamlLine[] = [];
    let blockIndent: number | null = null;

    while (this.index < this.lines.length) {
      const next = this.lines[this.index]!;
      const isBlank = next.raw.trim() === '';
      if (!isBlank) {
        if (next.indent <= parentIndent) break;
        if (blockIndent === null) blockIndent = next.indent;
        if (next.indent < blockIndent) break;
      }
      collected.push(next);
      this.index += 1;
    }

    const textLines = collected.map((line) => blockIndent === null ? '' : line.raw.slice(blockIndent));
    const lastContent = textLines.findLastIndex((line) => line !== '');
    const content = textLines.slice(0, lastContent + 1);
    const trailingBreaks = collected.slice(Math.max(0, lastContent)).filter((line) => line.hasBreak).length;
    const result = folded ? foldYamlBlock(content) : content.join('\n');

    if (chomp === 'keep') return result + '\n'.repeat(trailingBreaks);
    if (chomp === 'clip' && lastContent >= 0 && trailingBreaks > 0) return result + '\n';
    return result;
  }

  private parseSequence(seqIndent: number, depth: number): JsonArray {
    const arr: JsonArray = [];

    while (this.index < this.lines.length) {
      const line = this.lines[this.index]!;
      if (line.content === '') {
        this.index += 1;
        continue;
      }
      if (line.indent < seqIndent) break;
      if (line.indent > seqIndent) throw new SourceSyntaxError('Unexpected indentation in YAML sequence', line.offset);
      if (!YAML_SEQUENCE_ITEM.test(line.content)) break;

      const rest = line.content.slice(1).trimStart();
      const restOffset = line.offset + line.content.length - rest.length;
      const itemContentIndent = line.indent + 2;
      this.index += 1;

      if (rest === '') {
        this.skipBlankLines();
        const next = this.lines[this.index];
        if (!next || next.indent < itemContentIndent) {
          arr.push(null);
        } else {
          arr.push(this.parseNode(next.indent, depth + 1));
        }
      } else if (/^[|>][+-]?$/.test(rest)) {
        arr.push(this.parseBlockScalar(rest, line.indent));
      } else if (YAML_SEQUENCE_ITEM.test(rest) || findUnquotedColon(rest) >= 0) {
        // Treat inline sequence and mapping entries as child lines.
        const synthetic: YamlLine = {
          hasBreak: line.hasBreak,
          indent: itemContentIndent,
          content: rest,
          raw: ' '.repeat(itemContentIndent) + rest,
          offset: restOffset,
        };
        this.lines.splice(this.index, 0, synthetic);
        arr.push(this.parseNode(itemContentIndent, depth));
      } else {
        arr.push(parseYamlScalar(rest, depth + 1, restOffset));
      }
    }

    return arr;
  }

  private parseMapping(mapIndent: number, depth: number): JsonObject {
    const obj: JsonObject = {};

    while (this.index < this.lines.length) {
      const line = this.lines[this.index]!;
      if (line.content === '') {
        this.index += 1;
        continue;
      }
      if (line.indent < mapIndent) break;
      if (line.indent > mapIndent) throw new SourceSyntaxError('Unexpected indentation in YAML mapping', line.offset);
      if (YAML_SEQUENCE_ITEM.test(line.content)) break;

      const colonIdx = findUnquotedColon(line.content);
      if (colonIdx < 0) throw new SourceSyntaxError('Expected key: value in YAML mapping', line.offset);

      const rawKey = line.content.slice(0, colonIdx).trim();
      if (!rawKey) throw new SourceSyntaxError('Empty YAML key', line.offset);
      checkYamlScalarFeatures(rawKey, line.offset);
      const key = unquoteYamlString(rawKey) ?? rawKey;
      const rest = line.content.slice(colonIdx + 1).trimStart();
      this.index += 1;

      if (rest === '') {
        this.skipBlankLines();
        const next = this.lines[this.index];
        if (!next || next.indent < mapIndent) {
          obj[key] = null;
        } else if (next.indent === mapIndent && YAML_SEQUENCE_ITEM.test(next.content)) {
          // Common YAML style where sequence dashes align with the parent mapping key
          obj[key] = this.parseSequence(next.indent, depth + 1);
        } else if (next.indent > mapIndent) {
          obj[key] = this.parseNode(next.indent, depth + 1);
        } else {
          obj[key] = null;
        }
      } else if (/^[|>][+-]?$/.test(rest)) {
        obj[key] = this.parseBlockScalar(rest, line.indent);
      } else {
        obj[key] = parseYamlScalar(rest, depth + 1, line.offset + line.content.length - rest.length);
      }
    }

    return obj;
  }

  private skipBlankLines() {
    while (this.index < this.lines.length && this.lines[this.index]!.content === '') {
      this.index += 1;
    }
  }
}

export function parseYaml(input: string): JsonObject | JsonArray | null {
  const result = readYaml(input);
  return result && 'value' in result ? result.value : null;
}

function readYaml(input: string): SourceResult<JsonObject | JsonArray> {
  const cleaned = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rawLines = cleaned.split('\n');
  const lines: YamlLine[] = [];
  let lineStart = 0;
  let hasDocumentStart = false;
  let tabOffset: number | undefined;

  for (const [index, raw] of rawLines.entries()) {
    const indent = raw.match(/^ */)?.[0].length ?? 0;
    const content = stripInlineComment(raw).trim();
    const offset = lineStart + indent;
    lineStart += raw.length + 1;
    if (indent === 0 && (content === '---' || content === '...')) {
      if (content === '---' && lines.length === 0) hasDocumentStart = true;
      continue;
    }
    if (!content && lines.length === 0) continue;
    if (content && raw[indent] === '\t') tabOffset ??= offset;
    lines.push({ indent, content, raw, offset, hasBreak: index < rawLines.length - 1 });
  }

  const first = lines[0];
  if (!first) return null;
  const result = readSource(cleaned, () => {
    if (tabOffset !== undefined) throw new SourceSyntaxError('Tabs are not allowed in YAML indentation', tabOffset);
    const parsed = new YamlParser(lines).parse();
    return parsed !== null && typeof parsed === 'object' ? parsed : null;
  });
  // JSON and YAML share the flow prefixes { and [. Keep JSON diagnostics on
  // ambiguous input unless a YAML document marker or block syntax identifies it.
  return hasDocumentStart || YAML_SEQUENCE_ITEM.test(first.content) || findUnquotedColon(first.content) >= 0 ||
    (result && 'value' in result) ? result : null;
}

/* -------------------------------------------------------------------------- */
/* Unified Auto-Detection & Conversion                                        */
/* -------------------------------------------------------------------------- */

export function autoConvertToJson(input: string, indent = 2): AutoConvertResult {
  const strict = parseJsonStrict(input);
  function converted(format: DetectedFormat, result: NonNullable<SourceResult<JsonValue>>): AutoConvertResult {
    if ('error' in result) return { ok: false, format, error: result.error };
    return {
      ok: true,
      value: result.value,
      formatted: JSON.stringify(result.value, null, indent),
      format,
    };
  }

  if (strict.ok) return converted('json', { value: strict.value });
  if (strict.error.code === 'unsafe-number') return { ...strict, format: 'json' };
  const xml = readXml(input);
  if (xml) return converted('xml', xml);
  const urlParams = readUrlParams(input);
  if (urlParams && 'value' in urlParams) return converted('url-params', urlParams);
  const yaml = readYaml(input);
  if (yaml && 'value' in yaml) return converted('yaml', yaml);
  if (urlParams) return converted('url-params', urlParams);
  if (yaml) return converted('yaml', yaml);
  return { ...strict, format: 'json' };
}
