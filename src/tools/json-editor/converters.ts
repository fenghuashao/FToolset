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
  try {
    const parsed = JSON.parse(input) as JsonValue;
    return JSON.stringify(JSON.stringify(parsed));
  } catch {
    return JSON.stringify(input);
  }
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

  try {
    const nested = JSON.parse(candidate) as JsonValue;
    return { ok: true, text: JSON.stringify(nested, null, indent) };
  } catch {
    return { ok: true, text: candidate };
  }
}

export function sortJsonKeys(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(sortJsonKeys);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: JsonObject = {};
    for (const key of Object.keys(value).sort((a, b) => a.localeCompare(b))) {
      sorted[key] = sortJsonKeys(value[key]!);
    }
    return sorted;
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

function isValidXmlTagName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(name) && !name.toLowerCase().startsWith('xml');
}

function sanitizeXmlTagName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9_.:-]/g, '_');
  if (!cleaned || !/^[A-Za-z_]/.test(cleaned)) return `_${cleaned || 'item'}`;
  if (cleaned.toLowerCase().startsWith('xml')) return `_${cleaned}`;
  return cleaned;
}

function renderXmlNode(tagName: string, value: JsonValue, level: number): string {
  const pad = '  '.repeat(level);
  const tag = sanitizeXmlTagName(tagName);

  if (value === null) {
    return `${pad}<${tag} />`;
  }

  if (typeof value !== 'object') {
    const text = String(value);
    return text === '' ? `${pad}<${tag} />` : `${pad}<${tag}>${escapeXmlText(text)}</${tag}>`;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) return `${pad}<${tag} />`;
    return value.map((item) => renderXmlNode(tag, item, level)).join('\n');
  }

  const attrs: string[] = [];
  const childEntries: Array<[string, JsonValue]> = [];
  let textContent: string | null = null;

  for (const [key, entryVal] of Object.entries(value)) {
    if (key.startsWith('@_') && key.length > 2) {
      const attrName = sanitizeXmlTagName(key.slice(2));
      attrs.push(`${attrName}="${escapeXmlAttr(entryVal === null ? '' : String(entryVal))}"`);
    } else if (key === '#text') {
      textContent = entryVal === null ? '' : String(entryVal);
    } else {
      childEntries.push([key, entryVal]);
    }
  }

  const attrString = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';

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
    if (Array.isArray(childVal)) {
      if (childVal.length === 0) {
        lines.push(`${'  '.repeat(level + 1)}<${sanitizeXmlTagName(childKey)} />`);
      } else {
        for (const item of childVal) {
          lines.push(renderXmlNode(childKey, item, level + 1));
        }
      }
    } else {
      lines.push(renderXmlNode(childKey, childVal, level + 1));
    }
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
      if (isValidXmlTagName(onlyKey) && !Array.isArray(onlyValue)) {
        return renderXmlNode(onlyKey, onlyValue, 0);
      }
    }
  }

  if (Array.isArray(value)) {
    const items = value.map((item) => renderXmlNode('item', item, 1)).join('\n');
    return items ? `<${rootName}>\n${items}\n</${rootName}>` : `<${rootName} />`;
  }

  return renderXmlNode(rootName, value, 0);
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
