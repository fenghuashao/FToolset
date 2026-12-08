import { describe, expect, it } from 'vitest';
import {
  escapeJsonText,
  formatJsonValue,
  jsonToTypeScript,
  jsonToXml,
  minifyJsonValue,
  sortJsonKeys,
  unescapeJsonText,
} from '../../src/tools/json-editor/converters';
import { evaluateJsFilter } from '../../src/tools/json-editor/js-filter';
import { formatChildPath } from '../../src/tools/json-editor/JsonTree';
import {
  autoConvertToJson,
  parseJsonStrict,
  parseUrlParams,
  parseXml,
  parseYaml,
} from '../../src/tools/json-editor/parsers';
import type { JsonValue } from '../../src/tools/json-editor/types';

describe('JSON strict parser and auto-converters', () => {
  it.each([
    ['xml', '\r\n<root>\r\n  <a>1</b>\r\n</root>', 3, 7, 'Expected </a>'],
    ['xml', '<root\r\n  id=42 />', 2, 6, 'quoted XML attribute'],
    ['xml', '<root>\r\n  <a>\r\n', 3, 1, 'Expected </a>'],
    ['yaml', 'a: 1\r\n  b: 2', 2, 3, 'Unexpected indentation'],
    ['yaml', '---\r\n# note\r\nlist:\r\n  -   key: [1, 2}\r\n', 4, 17, 'Expected ]'],
    ['yaml', 'a:\r\n \tb: 2', 2, 2, 'Tabs are not allowed'],
    ['yaml', '---\r\nname: "abc\r\n', 2, 11, 'Unclosed YAML quoted string'],
    ['url-params', '?tag=x\r\nbody=y', 2, 1, 'Expected &'],
    ['url-params', '\r\n  ?tag=x&\r\n tag=y\r\n  body=z', 4, 3, 'Expected &'],
    ['url-params', 'a=1&\r\n  malformed', 2, 3, 'Expected a name=value'],
    ['url-params', 'a=1\r\n  &b=2&\r\n  bad%xy=3', 3, 6, 'Invalid percent encoding'],
  ] as const)('reports %s error in original CRLF input %j', (format, input, line, column, message) => {
    expect(autoConvertToJson(input)).toMatchObject({
      ok: false, format, error: { line, column, message: expect.stringContaining(message) },
    });
  });

  it('parses valid JSON and reports line/column for syntax errors', () => {
    expect(parseJsonStrict('{"a": 1}')).toEqual({ ok: true, value: { a: 1 } });

    expect(parseJsonStrict('{\r\n  "a": 1,\r\n  "b": ]\r\n}')).toMatchObject({
      ok: false, error: { message: expect.any(String), line: 3, column: 8 },
    });
    expect(autoConvertToJson('{\r\n  "a": [\r\n')).toMatchObject({
      ok: false, format: 'json', error: { line: 3, column: 1 },
    });
    expect(parseJsonStrict('{\r\n  "a" 1\r\n}')).toMatchObject({
      ok: false, error: { line: 2, column: 7 },
    });
    expect(parseJsonStrict('{\r\n  "a": nXll\r\n}')).toMatchObject({
      ok: false, error: { line: 2, column: 9 },
    });
  });

  it.each(['9223372036854775807', '1e400', '1e-400', '0.1234567890123456789', '-0'])(
    'keeps the original JSON when the number %s would change',
    (number) => {
      const source = `{\r\n  "value": ${number}\r\n}`;
      expect(autoConvertToJson(source)).toMatchObject({
        ok: false,
        format: 'json',
        error: { code: 'unsafe-number', line: 2, column: 12 },
      });
    },
  );

  it('allows equivalent numeric spellings, escaped quotes and numbers supplied as strings', () => {
    const source = '{"\u0034":"\\\"9223372036854775807\\\"", "decimals":[10e-1,1.2500,0e9999, 0.00000010]}';
    expect(autoConvertToJson(source)).toMatchObject({
      ok: true,
      format: 'json',
      value: { '4': '"9223372036854775807"', decimals: [1, 1.25, 0, 1e-7] },
    });
  });

  it('auto-converts URL Params from full URLs, leading ?, and raw query strings', () => {
    expect(parseUrlParams('https://example.com/api?page=2&tag=a&tag=b&q=hello+world#top')).toEqual({
      page: '2',
      tag: ['a', 'b'],
      q: 'hello world',
    });

    expect(parseUrlParams('?foo=bar&ids[]=1&ids[]=2')).toEqual({
      foo: 'bar',
      ids: ['1', '2'],
    });

    expect(parseUrlParams('user=alice&role=admin')).toEqual({
      user: 'alice',
      role: 'admin',
    });

    // Must not misclassify plain text or YAML as URL Params
    expect(parseUrlParams('hello world')).toBeNull();
    expect(parseUrlParams('a = b')).toBeNull();
    expect(parseUrlParams('name: alice')).toBeNull();
    expect(parseUrlParams('https://example.com/no-query')).toBeNull();
  });

  it('auto-converts XML with attributes, repeated elements, CDATA, comments, and entities', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <!-- comment -->
      <catalog id="42">
        <book lang="en">
          <title>Clean &amp; Clear</title>
          <summary><![CDATA[<raw> & text]]></summary>
        </book>
        <book lang="zh">
          <title>代码整洁之道</title>
        </book>
        <empty />
      </catalog>`;

    expect(parseXml(xml)).toEqual({
      catalog: {
        '@_id': '42',
        book: [
          {
            '@_lang': 'en',
            title: 'Clean & Clear',
            summary: '<raw> & text',
          },
          {
            '@_lang': 'zh',
            title: '代码整洁之道',
          },
        ],
        empty: '',
      },
    });

    // Rejects mismatched or malformed XML
    expect(parseXml('<root><a>1</b></root>')).toBeNull();
    expect(parseXml('a < b && c > d')).toBeNull();
  });

  it('accepts query delimiters at line breaks and preserves percent-encoded CRLF', () => {
    expect(autoConvertToJson('?tag=a&\r\n  tag=b\r\n &body=a%0D%0Ab\r\n')).toMatchObject({
      ok: true, format: 'url-params', value: { tag: ['a', 'b'], body: 'a\r\nb' },
    });
    expect(parseUrlParams('?body=a\r\nb')).toBeNull();
  });

  it('normalizes literal XML line endings while preserving explicit character references', () => {
    expect(autoConvertToJson('<item>\r\n<name>甲\r\n乙&#13;丙</name>\r\n<raw><![CDATA[a\rb]]></raw></item>'))
      .toMatchObject({ ok: true, format: 'xml', value: { item: { name: '甲\n乙\r丙', raw: 'a\nb' } } });
  });

  it('auto-converts YAML with nested objects, sequences, flow syntax, block scalars, and comments', () => {
    const yaml = `---
# service config
name: ftoolset
version: 1.3
enabled: true
empty: null
tags:
  - json
  - xml
  - yaml
users:
  - id: 1
    name: "Alice"
    roles: [admin, editor]
  - id: 2
    name: 'Bob'
    meta: { active: false, score: 99 }
notes: |
  line one
  line two
...`;

    expect(parseYaml(yaml)).toEqual({
      name: 'ftoolset',
      version: 1.3,
      enabled: true,
      empty: null,
      tags: ['json', 'xml', 'yaml'],
      users: [
        { id: 1, name: 'Alice', roles: ['admin', 'editor'] },
        { id: 2, name: 'Bob', meta: { active: false, score: 99 } },
      ],
      notes: 'line one\nline two\n',
    });

    // Must not misclassify plain prose as YAML
    expect(parseYaml('just a normal sentence')).toBeNull();
  });

  it('preserves CRLF YAML blocks and applies clip, strip and keep to the original line breaks', () => {
    const source = [
      'literal: |', '  甲', '  # literal text',
      'folded: >', '  first', '  second', '', '  next', '    * bullet', '  final', '',
      'strip: |-', '  line', '',
      'keep: >+', '  one', '  two', '', '',
    ].join('\r\n');
    expect(autoConvertToJson(source)).toMatchObject({
      ok: true,
      format: 'yaml',
      value: {
        literal: '甲\n# literal text\n',
        folded: 'first second\nnext\n  * bullet\nfinal\n',
        strip: 'line',
        keep: 'one two\n\n',
      },
    });
    expect(parseYaml('literal: |\r\n  no final break')).toEqual({ literal: 'no final break' });
  });

  it('preserves URL parameters as strings and keeps YAML numbers that would change as strings', () => {
    expect(parseUrlParams('?id=9223372036854775807&decimal=0.1234567890123456789'))
      .toEqual({ id: '9223372036854775807', decimal: '0.1234567890123456789' });
    expect(parseYaml('id: 9223372036854775807\ndecimal: 0.1234567890123456789\nnormal: 1.250'))
      .toEqual({ id: '9223372036854775807', decimal: '0.1234567890123456789', normal: 1.25 });
  });

  it.each(['&shared [a, b]', '*shared', '!!str 123'])(
    'rejects unsupported YAML syntax %s while allowing quoted literals',
    (scalar) => {
      expect(autoConvertToJson(`value: ${scalar}`)).toMatchObject({
        ok: false,
        format: 'yaml',
        error: { line: 1, column: 8, message: expect.stringContaining('anchors, aliases and tags') },
      });
      expect(parseYaml(`value: '${scalar}'`)).toEqual({ value: scalar });
    },
  );

  it('detects and converts JSON, URL Params, XML, and YAML via autoConvertToJson', () => {
    const fromJson = autoConvertToJson('{"a":1}');
    expect(fromJson.ok && fromJson.format).toBe('json');

    const fromUrl = autoConvertToJson('a=1&b=two');
    expect(fromUrl.ok && fromUrl.format).toBe('url-params');
    if (fromUrl.ok) expect(fromUrl.value).toEqual({ a: '1', b: 'two' });

    const fromXml = autoConvertToJson('<user><name>Ada</name></user>');
    expect(fromXml.ok && fromXml.format).toBe('xml');
    if (fromXml.ok) expect(fromXml.value).toEqual({ user: { name: 'Ada' } });

    const fromYaml = autoConvertToJson('name: Ada\nactive: true');
    expect(fromYaml.ok && fromYaml.format).toBe('yaml');
    if (fromYaml.ok) expect(fromYaml.value).toEqual({ name: 'Ada', active: true });
  });
});

describe('JSON converters (format, minify, escape/unescape, sort, XML, TypeScript)', () => {
  it('escapes and unescapes text containing out-of-range JSON numbers without changing the numbers', () => {
    const raw = '{ "id": 9223372036854775807, "value": 1e400 }';
    const escaped = escapeJsonText(raw);
    expect(JSON.parse(escaped)).toBe(raw);
    expect(unescapeJsonText(escaped)).toEqual({ ok: true, text: raw });
  });

  it('formats, minifies, sorts keys, escapes, and unescapes JSON', () => {
    const data: JsonValue = { b: 2, a: { d: 4, c: 3 } };
    expect(minifyJsonValue(data)).toBe('{"b":2,"a":{"d":4,"c":3}}');
    expect(formatJsonValue(sortJsonKeys(data), 2)).toBe(
      '{\n  "a": {\n    "c": 3,\n    "d": 4\n  },\n  "b": 2\n}',
    );

    const escaped = escapeJsonText('{\n  "msg": "hi \\"there\\""\n}');
    expect(escaped).toBe('"{\\"msg\\":\\"hi \\\\\\"there\\\\\\"\\"}"');

    const unescaped = unescapeJsonText(escaped);
    expect(unescaped).toEqual({
      ok: true,
      text: '{\n  "msg": "hi \\"there\\""\n}',
    });

    // Also unescapes bare unquoted escaped JSON
    const bareUnescaped = unescapeJsonText('{\\"a\\":1,\\"b\\":\\"ok\\"}');
    expect(bareUnescaped).toEqual({
      ok: true,
      text: '{\n  "a": 1,\n  "b": "ok"\n}',
    });

    expect(unescapeJsonText('{"plain": true}')).toEqual({ ok: false });
  });

  it('keeps every own data field when sorting nested keys', () => {
    const input = JSON.parse('{"z":[{"b":2,"__proto__":"literal value"}],"a":1}') as JsonValue;
    expect(minifyJsonValue(sortJsonKeys(input))).toBe(
      '{"a":1,"z":[{"__proto__":"literal value","b":2}]}',
    );
  });

  it('converts JSON to well-formed XML including attributes, arrays, and escaping', () => {
    const xml = jsonToXml({
      user: {
        '@_id': '7',
        name: 'A & B <dev>',
        roles: ['admin', 'ops'],
        empty: null,
      },
    });
    expect(xml).toBe([
      '<user id="7">',
      '  <name>A &amp; B &lt;dev&gt;</name>',
      '  <roles>admin</roles>',
      '  <roles>ops</roles>',
      '  <empty />',
      '</user>',
    ].join('\n'));

    expect(jsonToXml([1, 2])).toBe('<root>\n  <item>1</item>\n  <item>2</item>\n</root>');
  });

  it('preserves declared XML namespaces and sanitizes unbound or malformed names', () => {
    const source = '<doc:book xmlns="urn:book" xmlns:doc="urn:doc" xml:lang="en">\n'
      + '  <doc:title doc:id="7">FToolset</doc:title>\n'
      + '  <meta xmlns:info="urn:meta"><info:version /></meta>\n'
      + '</doc:book>';
    const imported = parseXml(source);
    expect(imported).not.toBeNull();
    const exported = jsonToXml(imported);
    expect(exported).toContain('<doc:book xmlns="urn:book" xmlns:doc="urn:doc" xml:lang="en">');
    expect(exported).toContain('<doc:title doc:id="7">FToolset</doc:title>');
    expect(exported).toContain('<info:version />');
    expect(parseXml(exported)).toEqual(imported);

    expect(jsonToXml({ 'my:key': 'test' })).toBe('<my_key>test</my_key>');
    expect(jsonToXml({ root: { '@_my:id': 1, '@_my_id': 2, 'my:key:extra': [] } })).toBe(
      '<root my_id="1" my_id_2="2">\n  <my_key_extra />\n</root>',
    );
  });

  it('generates clean TypeScript interfaces with optional fields, unions, and quoted keys', () => {
    const ts = jsonToTypeScript({
      'request-id': 'abc',
      count: 2,
      users: [
        { id: 1, name: 'Alice', nickname: 'Ali' },
        { id: 2, name: 'Bob', active: true },
      ],
      tags: ['a', 1],
      meta: null,
    });

    expect(ts).toContain('export interface Root {');
    expect(ts).toContain('"request-id": string;');
    expect(ts).toContain('count: number;');
    expect(ts).toContain('users: User[];');
    expect(ts).toContain('tags: (string | number)[];');
    expect(ts).toContain('meta: null;');
    expect(ts).toContain('export interface User {');
    expect(ts).toContain('nickname?: string;');
    expect(ts).toContain('active?: boolean;');
  });
});

describe('CSP-safe JavaScript filter evaluator', () => {
  const sample: JsonValue = {
    meta: { total: 3, env: 'prod' },
    users: [
      { id: 1, name: 'Alice', age: 28, active: true, tags: ['admin', 'dev'] },
      { id: 2, name: 'Bob', age: 17, active: false, tags: ['guest'] },
      { id: 3, name: 'Charlie', age: 34, active: true, tags: ['dev', 'ops'] },
    ],
  };

  it('supports implicit root shorthand, top-level keys, and $, data, root aliases', () => {
    expect(evaluateJsFilter(sample, '.meta.total')).toMatchObject({ ok: true, value: 3 });
    expect(evaluateJsFilter(sample, 'meta.env')).toMatchObject({ ok: true, value: 'prod' });
    expect(evaluateJsFilter(sample, '$.users[0].name')).toMatchObject({ ok: true, value: 'Alice' });
    expect(evaluateJsFilter(sample, 'data.users.length')).toMatchObject({ ok: true, value: 3 });
    expect(evaluateJsFilter(sample, 'root.users.at(-1).name')).toMatchObject({ ok: true, value: 'Charlie' });
    expect(evaluateJsFilter([{ name: 'first' }, { name: 'second' }], '[1].name')).toMatchObject({
      ok: true,
      value: 'second',
    });
    expect(evaluateJsFilter({ 'kebab-key': 42 }, '["kebab-key"]')).toMatchObject({
      ok: true,
      value: 42,
    });
  });

  it('supports chaining filter, map, reduce, sort (non-mutating), destructuring, templates, regex, and Set', () => {
    const activeNames = evaluateJsFilter(
      sample,
      'users.filter(u => u.active && u.age >= 25).map(({ id, name }) => ({ id, label: `${name} (#${id})` }))',
    );
    expect(activeNames).toMatchObject({
      ok: true,
      value: [
        { id: 1, label: 'Alice (#1)' },
        { id: 3, label: 'Charlie (#3)' },
      ],
    });

    const totalAge = evaluateJsFilter(sample, 'users.reduce((sum, u) => sum + u.age, 0)');
    expect(totalAge).toMatchObject({ ok: true, value: 79 });

    const uniqueTags = evaluateJsFilter(sample, '[...new Set(users.flatMap(u => u.tags))]');
    expect(uniqueTags).toMatchObject({ ok: true, value: ['admin', 'dev', 'guest', 'ops'] });

    const regexMatch = evaluateJsFilter(sample, 'users.filter(u => /^c/i.test(u.name)).map(u => u.name)');
    expect(regexMatch).toMatchObject({ ok: true, value: ['Charlie'] });

    const sortedByAgeDesc = evaluateJsFilter(sample, 'users.sort((a, b) => b.age - a.age).map(u => u.id)');
    expect(sortedByAgeDesc).toMatchObject({ ok: true, value: [3, 1, 2] });
    // Ensure original array order was NOT mutated
    expect((sample as { users: Array<{ id: number }> }).users.map((u) => u.id)).toEqual([1, 2, 3]);

    // Optional chaining and nullish coalescing
    const opt = evaluateJsFilter(sample, 'users[99]?.name ?? "missing"');
    expect(opt).toMatchObject({ ok: true, value: 'missing' });

    // Block arrow body with const + return
    const blockBody = evaluateJsFilter(
      sample,
      'users.map(u => { const upper = u.name.toUpperCase(); return `${upper}:${u.age}`; })',
    );
    expect(blockBody).toMatchObject({ ok: true, value: ['ALICE:28', 'BOB:17', 'CHARLIE:34'] });
  });

  it('blocks prototype escape attempts and unsafe globals', () => {
    expect(evaluateJsFilter(sample, 'users.constructor')).toMatchObject({ ok: false });
    expect(evaluateJsFilter(sample, '$.__proto__')).toMatchObject({ ok: false });
    expect(evaluateJsFilter(sample, 'window')).toMatchObject({ ok: false });
    expect(evaluateJsFilter(sample, 'globalThis')).toMatchObject({ ok: false });
    expect(evaluateJsFilter(sample, 'fetch("https://example.com")')).toMatchObject({ ok: false });
  });

  it('formats tree node child paths as valid JS filter expressions', () => {
    expect(formatChildPath('$', 'users')).toBe('users');
    expect(formatChildPath('users', 0)).toBe('users[0]');
    expect(formatChildPath('users[0]', 'first-name')).toBe('users[0]["first-name"]');
    expect(formatChildPath('$', 0)).toBe('$[0]');
  });
});
