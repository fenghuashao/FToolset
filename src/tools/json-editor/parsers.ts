import type {
  AutoConvertResult,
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
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lastLineStart = i + 1;
    }
  }
  return { line, column: clamped - lastLineStart + 1 };
}

function extractJsonError(input: string, error: unknown): JsonParseErrorInfo {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const lineColMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(rawMessage);
  if (lineColMatch) {
    return {
      message: rawMessage,
      line: Number(lineColMatch[1]),
      column: Number(lineColMatch[2]),
    };
  }
  const posMatch = /position\s+(\d+)/i.exec(rawMessage);
  if (posMatch) {
    const pos = Number(posMatch[1]);
    const { line, column } = offsetToLineColumn(input, pos);
    return { message: rawMessage, line, column };
  }
  return { message: rawMessage };
}

export function parseJsonStrict(input: string): StrictJsonResult {
  const cleaned = input.replace(/^\uFEFF/, '');
  try {
    const value = JSON.parse(cleaned) as JsonValue;
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: extractJsonError(cleaned, error) };
  }
}

/* -------------------------------------------------------------------------- */
/* URL Params -> JSON                                                         */
/* -------------------------------------------------------------------------- */

const URL_PARAM_KEY_RE = /^[A-Za-z0-9_.\-$%@~]+(?:\[\])?$/;

export function parseUrlParams(input: string): JsonObject | null {
  const trimmed = input.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('<')) return null;

  let query = '';
  let explicitUrlOrQuery = false;

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (!parsed.search || parsed.search === '?') return null;
      query = parsed.search.slice(1);
      explicitUrlOrQuery = true;
    } catch {
      return null;
    }
  } else if (trimmed.startsWith('?')) {
    const hashIdx = trimmed.indexOf('#');
    query = (hashIdx >= 0 ? trimmed.slice(1, hashIdx) : trimmed.slice(1)).trim();
    explicitUrlOrQuery = true;
  } else {
    const hashIdx = trimmed.indexOf('#');
    const candidate = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const questionIdx = candidate.indexOf('?');
    if (questionIdx > 0 && /^[^\s]+\?[^\s]+$/.test(candidate)) {
      query = candidate.slice(questionIdx + 1);
      explicitUrlOrQuery = true;
    } else {
      if (!candidate.includes('=')) return null;
      // Reject YAML-like key: value lines or prose with unencoded spaces around '='
      if (/:\s/.test(candidate) && !candidate.includes('&')) return null;
      query = candidate;
    }
  }

  if (!query) return null;

  const segments = query.split('&').filter((part) => part.length > 0);
  if (segments.length === 0) return null;

  let eqCount = 0;
  for (const segment of segments) {
    const eqIndex = segment.indexOf('=');
    if (eqIndex <= 0) {
      if (!explicitUrlOrQuery) return null;
      continue;
    }
    const rawKey = segment.slice(0, eqIndex);
    const rawVal = segment.slice(eqIndex + 1);
    if (!explicitUrlOrQuery) {
      // Avoid misclassifying plain text like "a = b" or CSS/code snippets as query strings
      if (/\s/.test(rawKey) || /\s/.test(rawVal)) return null;
      let decodedKey: string;
      try {
        decodedKey = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      } catch {
        return null;
      }
      if (!URL_PARAM_KEY_RE.test(rawKey) && !URL_PARAM_KEY_RE.test(decodedKey)) return null;
    }
    eqCount += 1;
  }

  if (eqCount === 0) return null;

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

  return count > 0 ? result : null;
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

  parse(): JsonObject | null {
    this.skipProlog();
    if (this.pos >= this.len || this.src[this.pos] !== '<') return null;
    const element = this.parseElement(0);
    if (!element) return null;
    this.skipMisc();
    if (this.pos !== this.len) return null;
    return { [element.name]: element.value };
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
        if (end < 0) return;
        this.pos = end + 3;
      } else if (this.src.startsWith('<?', this.pos)) {
        const end = this.src.indexOf('?>', this.pos + 2);
        if (end < 0) return;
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
      if (depth !== 0) return;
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

  private parseElement(depth: number): { name: string; value: JsonValue } | null {
    if (depth > MAX_XML_DEPTH) return null;
    if (this.src[this.pos] !== '<') return null;
    this.pos += 1;

    const name = this.readName();
    if (!name) return null;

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
      if (this.pos === beforeWs) return null;

      const attrName = this.readName();
      if (!attrName) return null;
      this.skipWhitespace();
      if (this.src[this.pos] !== '=') return null;
      this.pos += 1;
      this.skipWhitespace();
      const quote = this.src[this.pos];
      if (quote !== '"' && quote !== "'") return null;
      this.pos += 1;
      const valStart = this.pos;
      const valEnd = this.src.indexOf(quote, valStart);
      if (valEnd < 0) return null;
      attrs[`@_${attrName}`] = decodeXmlEntities(this.src.slice(valStart, valEnd));
      hasAttrs = true;
      this.pos = valEnd + 1;
    }

    const children: Array<{ name: string; value: JsonValue }> = [];
    const textChunks: string[] = [];

    while (this.pos < this.len) {
      if (this.src.startsWith('</', this.pos)) {
        this.pos += 2;
        const closeName = this.readName();
        if (closeName !== name) return null;
        this.skipWhitespace();
        if (this.src[this.pos] !== '>') return null;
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
        if (end < 0) return null;
        textChunks.push(this.src.slice(this.pos + 9, end));
        this.pos = end + 3;
      } else if (this.src.startsWith('<!--', this.pos)) {
        const end = this.src.indexOf('-->', this.pos + 4);
        if (end < 0) return null;
        this.pos = end + 3;
      } else if (this.src.startsWith('<?', this.pos)) {
        const end = this.src.indexOf('?>', this.pos + 2);
        if (end < 0) return null;
        this.pos = end + 2;
      } else if (this.src[this.pos] === '<') {
        const child = this.parseElement(depth + 1);
        if (!child) return null;
        children.push(child);
      } else {
        const nextTag = this.src.indexOf('<', this.pos);
        if (nextTag < 0) return null;
        const rawText = this.src.slice(this.pos, nextTag);
        textChunks.push(decodeXmlEntities(rawText));
        this.pos = nextTag;
      }
    }

    return null;
  }
}

export function parseXml(input: string): JsonObject | null {
  const cleaned = input.replace(/^\uFEFF/, '').trim();
  if (!cleaned.startsWith('<')) return null;
  return new XmlParser(cleaned).parse();
}

/* -------------------------------------------------------------------------- */
/* YAML -> JSON (Pure TypeScript, Node & Browser isomorphic)                  */
/* -------------------------------------------------------------------------- */

interface YamlLine {
  readonly indent: number;
  readonly content: string;
  readonly raw: string;
}

const MAX_YAML_DEPTH = 100;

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

function splitTopLevelCommas(text: string): string[] | null {
  const parts: string[] = [];
  let quote: '"' | "'" | null = null;
  let braceDepth = 0;
  let bracketDepth = 0;
  let start = 0;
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
      braceDepth -= 1;
      if (braceDepth < 0) return null;
    } else if (ch === '[') {
      bracketDepth += 1;
    } else if (ch === ']') {
      bracketDepth -= 1;
      if (bracketDepth < 0) return null;
    } else if (ch === ',' && braceDepth === 0 && bracketDepth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (quote !== null || braceDepth !== 0 || bracketDepth !== 0) return null;
  const tail = text.slice(start).trim();
  if (tail.length > 0) parts.push(tail);
  return parts;
}

function parseYamlScalar(raw: string, depth: number): JsonValue {
  if (depth > MAX_YAML_DEPTH) throw new Error('YAML nesting too deep');
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === 'null' || trimmed === 'Null' || trimmed === 'NULL' || trimmed === '~') {
    return null;
  }
  if (trimmed === 'true' || trimmed === 'True' || trimmed === 'TRUE') return true;
  if (trimmed === 'false' || trimmed === 'False' || trimmed === 'FALSE') return false;

  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    const unquoted = unquoteYamlString(trimmed);
    if (unquoted !== null) return unquoted;
  }

  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    const items = splitTopLevelCommas(inner);
    if (!items) throw new Error('Invalid YAML flow sequence');
    return items.map((item) => parseYamlScalar(item, depth + 1));
  }

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return {};
    const entries = splitTopLevelCommas(inner);
    if (!entries) throw new Error('Invalid YAML flow mapping');
    const obj: JsonObject = {};
    for (const entry of entries) {
      const colonIdx = findUnquotedColon(entry);
      if (colonIdx < 0) throw new Error('Invalid YAML flow mapping entry');
      const rawKey = entry.slice(0, colonIdx).trim();
      const rawVal = entry.slice(colonIdx + 1).trim();
      const key = unquoteYamlString(rawKey) ?? rawKey;
      obj[key] = parseYamlScalar(rawVal, depth + 1);
    }
    return obj;
  }

  // Numbers (integers without unsafe precision loss, floats, scientific, hex)
  if (/^-?(?:0|[1-9][0-9]*)$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isSafeInteger(num)) return num;
    return trimmed;
  }
  if (/^-?(?:0|[1-9][0-9]*)\.[0-9]+(?:[eE][+-]?[0-9]+)?$/.test(trimmed) || /^-?(?:0|[1-9][0-9]*)[eE][+-]?[0-9]+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  if (/^0x[0-9a-fA-F]+$/.test(trimmed)) {
    const num = Number.parseInt(trimmed, 16);
    if (Number.isSafeInteger(num)) return num;
  }

  return trimmed;
}

class YamlParser {
  private index = 0;

  constructor(private readonly lines: YamlLine[]) {}

  parse(): JsonValue {
    if (this.lines.length === 0) throw new Error('Empty YAML');
    const firstIndent = this.lines[0]?.indent ?? 0;
    const value = this.parseNode(firstIndent, 0);
    if (this.index < this.lines.length) {
      throw new Error('Unexpected trailing YAML content');
    }
    return value;
  }

  private parseNode(expectedIndent: number, depth: number): JsonValue {
    if (depth > MAX_YAML_DEPTH) throw new Error('YAML nesting too deep');
    const line = this.lines[this.index];
    if (!line) return null;

    if (this.isSequenceItem(line.content)) {
      return this.parseSequence(expectedIndent, depth + 1);
    }
    if (findUnquotedColon(line.content) >= 0) {
      return this.parseMapping(expectedIndent, depth + 1);
    }
    this.index += 1;
    return parseYamlScalar(line.content, depth + 1);
  }

  private isSequenceItem(content: string): boolean {
    return content === '-' || content.startsWith('- ') || content.startsWith('-\t');
  }

  private parseBlockScalar(header: string, parentIndent: number): string {
    const folded = header.startsWith('>');
    const chomp = header.includes('-') ? 'strip' : header.includes('+') ? 'keep' : 'clip';
    const collected: Array<{ indent: number; raw: string; blank: boolean }> = [];
    let blockIndent: number | null = null;

    while (this.index < this.lines.length) {
      const next = this.lines[this.index]!;
      const isBlank = next.raw.trim() === '';
      if (!isBlank) {
        if (next.indent <= parentIndent) break;
        if (blockIndent === null) blockIndent = next.indent;
        if (next.indent < blockIndent) break;
      }
      collected.push({ indent: next.indent, raw: next.raw, blank: isBlank });
      this.index += 1;
    }

    const baseIndent = blockIndent ?? parentIndent + 2;
    const textLines = collected.map((item) => (item.blank ? '' : item.raw.slice(baseIndent)));

    let result: string;
    if (!folded) {
      result = textLines.join('\n');
    } else {
      const parts: string[] = [];
      for (let i = 0; i < textLines.length; i += 1) {
        const cur = textLines[i]!;
        if (i === 0) {
          parts.push(cur);
        } else if (cur === '') {
          parts.push('\n');
        } else if (textLines[i - 1] === '') {
          parts.push(cur);
        } else {
          parts.push(` ${cur}`);
        }
      }
      result = parts.join('');
    }

    if (chomp === 'strip') return result.replace(/\n+$/, '');
    if (chomp === 'keep') return `${result}\n`;
    return result.replace(/\n+$/, '');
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
      if (line.indent > seqIndent) throw new Error('Unexpected indentation in YAML sequence');
      if (!this.isSequenceItem(line.content)) break;

      const rest = line.content.slice(1).trim();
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
      } else if (this.isSequenceItem(rest)) {
        // Inline nested sequence: "- - value"
        const synthetic: YamlLine = {
          indent: itemContentIndent,
          content: rest,
          raw: ' '.repeat(itemContentIndent) + rest,
        };
        this.lines.splice(this.index, 0, synthetic);
        arr.push(this.parseSequence(itemContentIndent, depth + 1));
      } else if (findUnquotedColon(rest) >= 0) {
        // Inline mapping inside sequence item: "- key: val\n  key2: val2"
        const synthetic: YamlLine = {
          indent: itemContentIndent,
          content: rest,
          raw: ' '.repeat(itemContentIndent) + rest,
        };
        this.lines.splice(this.index, 0, synthetic);
        arr.push(this.parseMapping(itemContentIndent, depth + 1));
      } else {
        arr.push(parseYamlScalar(rest, depth + 1));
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
      if (line.indent > mapIndent) throw new Error('Unexpected indentation in YAML mapping');
      if (this.isSequenceItem(line.content)) break;

      const colonIdx = findUnquotedColon(line.content);
      if (colonIdx < 0) throw new Error('Expected key: value in YAML mapping');

      const rawKey = line.content.slice(0, colonIdx).trim();
      if (!rawKey) throw new Error('Empty YAML key');
      const key = unquoteYamlString(rawKey) ?? rawKey;
      const rest = line.content.slice(colonIdx + 1).trim();
      this.index += 1;

      if (rest === '') {
        this.skipBlankLines();
        const next = this.lines[this.index];
        if (!next || next.indent < mapIndent) {
          obj[key] = null;
        } else if (next.indent === mapIndent && this.isSequenceItem(next.content)) {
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
        obj[key] = parseYamlScalar(rest, depth + 1);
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
  const cleaned = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rawLines = cleaned.split('\n');
  const lines: YamlLine[] = [];

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (trimmed === '---' || trimmed === '...') continue;
    const stripped = stripInlineComment(raw);
    const content = stripped.trim();
    if (content === '') {
      // Preserve blank lines only if we've started content (needed for block scalars)
      if (lines.length > 0) {
        lines.push({ indent: 0, content: '', raw });
      }
      continue;
    }
    const leadingSpaces = raw.match(/^[ ]*/)?.[0].length ?? 0;
    if (raw.slice(leadingSpaces).startsWith('\t')) return null;
    lines.push({ indent: leadingSpaces, content, raw });
  }

  while (lines.length > 0 && lines[lines.length - 1]!.content === '') {
    lines.pop();
  }

  if (lines.length === 0) return null;

  try {
    const parsed = new YamlParser(lines).parse();
    // Only auto-accept YAML when it produces a structured object or array
    // so arbitrary prose like "hello world" is never silently converted.
    if (parsed !== null && typeof parsed === 'object') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Unified Auto-Detection & Conversion                                        */
/* -------------------------------------------------------------------------- */

export function autoConvertToJson(input: string, indent = 2): AutoConvertResult {
  const strict = parseJsonStrict(input);
  if (strict.ok) {
    return {
      ok: true,
      value: strict.value,
      formatted: JSON.stringify(strict.value, null, indent),
      format: 'json',
    };
  }

  const trimmed = input.trim();
  if (!trimmed) return strict;

  if (trimmed.startsWith('<')) {
    const xml = parseXml(trimmed);
    if (xml) {
      return {
        ok: true,
        value: xml,
        formatted: JSON.stringify(xml, null, indent),
        format: 'xml',
      };
    }
  }

  const urlParams = parseUrlParams(trimmed);
  if (urlParams) {
    return {
      ok: true,
      value: urlParams,
      formatted: JSON.stringify(urlParams, null, indent),
      format: 'url-params',
    };
  }

  const yaml = parseYaml(trimmed);
  if (yaml) {
    return {
      ok: true,
      value: yaml,
      formatted: JSON.stringify(yaml, null, indent),
      format: 'yaml',
    };
  }

  return strict;
}
