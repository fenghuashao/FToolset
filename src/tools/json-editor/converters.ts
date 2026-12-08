import { parseJsonStrict } from './parsers';
import type { JsonArray, JsonObject, JsonValue } from './types';

export function formatJsonValue(value: JsonValue, indent = 2): string {
  return JSON.stringify(value, null, indent);
}

export function minifyJsonValue(value: JsonValue): string {
  return JSON.stringify(value);
}

/**
 * Escapes JSON (or raw text) into an escaped JSON string literal so it can be
 * embedded inside strings (e.g. payloads, Java/Go/JS literals, curl bodies).
 */
export function escapeJsonText(input: string): string {
  const parsed = parseJsonStrict(input);
  if (parsed.ok) return JSON.stringify(JSON.stringify(parsed.value));
  return JSON.stringify(input);
}

/**
 * Unescapes one layer of JSON string escaping. Supports both quoted JSON string
 * literals (`"{\"a\":1}"`) and bare escaped strings (`{\"a\":1}`).
 */
export function unescapeJsonText(input: string, indent = 2): { ok: true; text: string } | { ok: false } {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false };

  let candidate: string | null = null;

  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === 'string') {
        candidate = parsed;
      }
    } catch {
      return { ok: false };
    }
  } else if (/\\["\\/bfnrtu]/.test(trimmed)) {
    try {
      const parsed: unknown = JSON.parse(`"${trimmed.replace(/(^|[^\\])"/g, '$1\\"')}"`);
      if (typeof parsed === 'string') {
        candidate = parsed;
      }
    } catch {
      return { ok: false };
    }
  }

  if (candidate === null) return { ok: false };

  const nested = parseJsonStrict(candidate);
  return { ok: true, text: nested.ok ? JSON.stringify(nested.value, null, indent) : candidate };
}

export function sortJsonKeys(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(sortJsonKeys);
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
    return Object.fromEntries(entries.map(([key, entryValue]) => [key, sortJsonKeys(entryValue)]));
  }
  return value;
}

/* -------------------------------------------------------------------------- */
/* JSON -> XML                                                                */
/* -------------------------------------------------------------------------- */

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlAttr(value: string): string {
  return escapeXmlText(value)
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const XML_NAME_PART = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const XML_QUALIFIED_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?$/;
const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';

function namespaceDeclaration(name: string, value: JsonValue): string | null {
  if (typeof value !== 'string' || /\s/.test(value) || value === XMLNS_NAMESPACE) return null;
  if (name === 'xmlns') return value === XML_NAMESPACE ? null : '';
  if (!name.startsWith('xmlns:')) return null;

  const prefix = name.slice('xmlns:'.length);
  if (!XML_NAME_PART.test(prefix) || !value) return null;
  if (prefix === 'xml') return value === XML_NAMESPACE ? prefix : null;
  return prefix.toLowerCase().startsWith('xml') || value === XML_NAMESPACE ? null : prefix;
}

function sanitizeXmlName(name: string, namespaces: ReadonlyMap<string, string>): string {
  const [prefix, localName, extraPart] = name.split(':');
  if (prefix && localName && extraPart === undefined && namespaces.has(prefix)
    && XML_NAME_PART.test(localName)) {
    return name;
  }

  const cleaned = name.replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!cleaned || !/^[A-Za-z_]/.test(cleaned)) return `_${cleaned || 'item'}`;
  if (cleaned.toLowerCase().startsWith('xml')) return `_${cleaned}`;
  return cleaned;
}

function expandedXmlAttributeName(name: string, namespaces: ReadonlyMap<string, string>): string {
  const separator = name.indexOf(':');
  if (separator < 0) return name;
  return `${namespaces.get(name.slice(0, separator))}\n${name.slice(separator + 1)}`;
}

function renderXmlNode(
  tagName: string,
  value: JsonValue,
  level: number,
  inheritedNamespaces: ReadonlyMap<string, string> = new Map([['xml', XML_NAMESPACE]]),
): string {
  const pad = '  '.repeat(level);
  if (Array.isArray(value) && value.length > 0) {
    return value.map((item) => renderXmlNode(tagName, item, level, inheritedNamespaces)).join('\n');
  }

  const attrs: Array<[string, JsonValue]> = [];
  const childEntries: Array<[string, JsonValue]> = [];
  const declarations = new Map<string, string>();
  let textContent: string | null = null;

  if (value !== null && typeof value === 'object') {
    for (const [key, entryVal] of Object.entries(value)) {
      if (key.startsWith('@_') && key.length > 2) {
        const attrName = key.slice(2);
        const prefix = namespaceDeclaration(attrName, entryVal);
        if (prefix !== null && typeof entryVal === 'string') {
          declarations.set(prefix, entryVal);
        } else {
          attrs.push([attrName, entryVal]);
        }
      } else if (key === '#text') {
        textContent = entryVal === null ? '' : String(entryVal);
      } else {
        childEntries.push([key, entryVal]);
      }
    }
  }

  const namespaces = declarations.size === 0
    ? inheritedNamespaces
    : new Map([...inheritedNamespaces, ...declarations]);
  const tag = sanitizeXmlName(tagName, namespaces);

  if (value === null) {
    return `${pad}<${tag} />`;
  }

  if (typeof value !== 'object') {
    const text = String(value);
    return text === '' ? `${pad}<${tag} />` : `${pad}<${tag}>${escapeXmlText(text)}</${tag}>`;
  }

  const renderedAttrs = [...declarations].map(([prefix, uri]) =>
    `xmlns${prefix ? `:${prefix}` : ''}="${escapeXmlAttr(uri)}"`,
  );
  const usedAttributeNames = new Set<string>();
  for (const [rawName, entryVal] of attrs) {
    const name = sanitizeXmlName(rawName, namespaces);
    let uniqueName = name;
    let suffix = 2;
    while (usedAttributeNames.has(expandedXmlAttributeName(uniqueName, namespaces))) {
      uniqueName = `${name}_${suffix}`;
      suffix += 1;
    }
    usedAttributeNames.add(expandedXmlAttributeName(uniqueName, namespaces));
    renderedAttrs.push(`${uniqueName}="${escapeXmlAttr(entryVal === null ? '' : String(entryVal))}"`);
  }

  const attrString = renderedAttrs.length > 0 ? ` ${renderedAttrs.join(' ')}` : '';

  if (childEntries.length === 0) {
    if (textContent === null || textContent === '') {
      return `${pad}<${tag}${attrString} />`;
    }
    return `${pad}<${tag}${attrString}>${escapeXmlText(textContent)}</${tag}>`;
  }

  const lines: string[] = [`${pad}<${tag}${attrString}>`];
  if (textContent !== null && textContent !== '') {
    lines.push(`${'  '.repeat(level + 1)}${escapeXmlText(textContent)}`);
  }
  for (const [childKey, childVal] of childEntries) {
    lines.push(renderXmlNode(childKey, childVal, level + 1, namespaces));
  }
  lines.push(`${pad}</${tag}>`);
  return lines.join('\n');
}

export function jsonToXml(value: JsonValue, rootName = 'root'): string {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1) {
      const onlyKey = keys[0]!;
      const onlyValue = value[onlyKey]!;
      const hasReservedName = onlyKey.toLowerCase().startsWith('xml') && !onlyKey.startsWith('xml:');
      if (!hasReservedName && XML_QUALIFIED_NAME.test(onlyKey) && !Array.isArray(onlyValue)) {
        return renderXmlNode(onlyKey, onlyValue, 0);
      }
    }
  }

  if (Array.isArray(value)) {
    return renderXmlNode(rootName, value.length > 0 ? { item: value } : null, 0);
  }

  return renderXmlNode(rootName, value, 0);
}

export function hasUnsupportedXmlCharacters(xml: string): boolean {
  // XML 1.0 cannot represent these characters even as character references.
  return /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(xml);
}

/* -------------------------------------------------------------------------- */
/* JSON -> TypeScript                                                         */
/* -------------------------------------------------------------------------- */

const TS_IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function toPascalCase(raw: string): string {
  const words = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (words.length === 0) return 'Item';
  const joined = words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('');
  return /^[0-9]/.test(joined) ? `Item${joined}` : joined;
}

function singularizeName(pascal: string): string {
  if (pascal.length > 4 && pascal.endsWith('ies')) {
    return `${pascal.slice(0, -3)}y`;
  }
  if (pascal.length > 3 && pascal.endsWith('s') && !pascal.endsWith('ss') && !pascal.endsWith('us')) {
    return pascal.slice(0, -1);
  }
  return `${pascal}Item`;
}

function formatTsPropertyKey(key: string): string {
  return TS_IDENTIFIER_RE.test(key) ? key : JSON.stringify(key);
}

interface GeneratedInterface {
  readonly name: string;
  readonly body: string;
}

export function jsonToTypeScript(value: JsonValue, rootName = 'Root'): string {
  const interfaces: GeneratedInterface[] = [];
  const usedNames = new Set<string>();
  const bodyToName = new Map<string, string>();

  function reserveName(preferred: string): string {
    const base = toPascalCase(preferred);
    if (!usedNames.has(base)) {
      usedNames.add(base);
      return base;
    }
    let suffix = 2;
    while (usedNames.has(`${base}${suffix}`)) {
      suffix += 1;
    }
    const next = `${base}${suffix}`;
    usedNames.add(next);
    return next;
  }

  function mergeObjectShapes(objects: JsonObject[], nameHint: string): string {
    const keyOrder: string[] = [];
    const keyCounts = new Map<string, number>();
    const keyValues = new Map<string, JsonValue[]>();

    for (const obj of objects) {
      for (const [key, val] of Object.entries(obj)) {
        if (!keyCounts.has(key)) {
          keyOrder.push(key);
          keyCounts.set(key, 0);
          keyValues.set(key, []);
        }
        keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
        keyValues.get(key)!.push(val);
      }
    }

    if (keyOrder.length === 0) {
      return 'Record<string, unknown>';
    }

    const propLines = keyOrder.map((key) => {
      const vals = keyValues.get(key)!;
      const optional = (keyCounts.get(key) ?? 0) < objects.length ? '?' : '';
      const propType = inferUnionType(vals, key);
      return `  ${formatTsPropertyKey(key)}${optional}: ${propType};`;
    });

    const body = `{\n${propLines.join('\n')}\n}`;
    const existing = bodyToName.get(body);
    if (existing) return existing;

    const name = reserveName(nameHint);
    bodyToName.set(body, name);
    interfaces.push({ name, body });
    return name;
  }

  function inferUnionType(values: JsonValue[], nameHint: string): string {
    const types = new Set<string>();
    const plainObjects: JsonObject[] = [];
    const arrayItems: JsonValue[] = [];
    let hasArray = false;

    for (const val of values) {
      if (val === null) {
        types.add('null');
      } else if (Array.isArray(val)) {
        hasArray = true;
        arrayItems.push(...val);
      } else if (typeof val === 'object') {
        plainObjects.push(val);
      } else {
        types.add(typeof val);
      }
    }

    if (plainObjects.length > 0) {
      types.add(mergeObjectShapes(plainObjects, nameHint));
    }

    if (hasArray) {
      if (arrayItems.length === 0) {
        types.add('unknown[]');
      } else {
        const elemType = inferUnionType(arrayItems, singularizeName(toPascalCase(nameHint)));
        const wrapped = elemType.includes(' | ') ? `(${elemType})[]` : `${elemType}[]`;
        types.add(wrapped);
      }
    }

    return Array.from(types).join(' | ') || 'unknown';
  }

  function inferSingle(val: JsonValue, nameHint: string): string {
    if (val === null) return 'null';
    if (Array.isArray(val)) {
      if (val.length === 0) return 'unknown[]';
      const elemType = inferUnionType(val as JsonArray, singularizeName(toPascalCase(nameHint)));
      return elemType.includes(' | ') ? `(${elemType})[]` : `${elemType}[]`;
    }
    if (typeof val === 'object') {
      return mergeObjectShapes([val], nameHint);
    }
    return typeof val;
  }

  const rootType = inferSingle(value, rootName);

  const declarations = interfaces
    .slice()
    .reverse()
    .map((item) => `export interface ${item.name} ${item.body}`);

  if (!interfaces.some((item) => item.name === rootName)) {
    declarations.unshift(`export type ${toPascalCase(rootName)} = ${rootType};`);
  }

  return declarations.join('\n\n');
}
